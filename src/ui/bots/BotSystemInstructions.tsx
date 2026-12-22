// Under the bot's prompt in About (desktop renderer/components/bots/BotSystemInstructions.tsx): Mousse's own text of the
// bot's chat turns as one quiet line, with Edited while the owner's edit stands in for it. It opens a sheet that reads
// the text from the bot's computer (`bots.systemInstructions.get`) and saves an edit or a reset there (`.set`), sent
// with the text it was made on, so an edit made on another device meanwhile is never overwritten. A phone at Use is told
// it needs Full control there.
import { useState } from 'react'
import {
  botSystemTextSize,
  BotStaleError,
  BOTS_FULL_NEEDED,
  isBotsFullNeeded,
  isUncertainOutcome,
  type BotSystemInstructions as Loaded,
  type ComputerBots,
  type ListBot,
} from '../../connection/bots'
import { AlertTriangle, Pencil } from '../components/icons'
import { Button, Spinner } from '../components/primitives'
import { Sheet } from '../components/Sheet'

const EDITED_TIP = 'You changed it. Reset to default puts back Mousse’s text.'
const BEHIND_TIP = 'Mousse’s text changed since your edit. Reset to default brings the new one.'

const errorText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Something went wrong.')

/** A save or reset refused because the text changed on another device since it was opened: nothing was written. */
export const SYSTEM_TEXT_CHANGED = 'These changed on another device since you opened them. Your edit isn’t saved.'
/** A save or reset the computer didn't confirm. */
export const SYSTEM_TEXT_UNCONFIRMED = 'The computer didn’t confirm this change. It may not be saved.'

export function BotSystemInstructions({ bot, bots, needsFull = false }: {
  bot: Pick<ListBot, 'id' | 'name' | 'systemEdited'>
  bots: ComputerBots
  /** This phone is at Use on the bot's computer (read elsewhere on the page): the line is greyed with why. */
  needsFull?: boolean
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refused, setRefused] = useState(false)
  /** The last save or reset was refused as stale, or not confirmed: the draft stays, and the current text can be seen. */
  const [elsewhere, setElsewhere] = useState<'stale' | 'unconfirmed' | null>(null)

  if (!bots.systemInstructions) return null
  const blocked = needsFull || refused ? BOTS_FULL_NEEDED : undefined
  const open = draft !== null && loaded !== null

  const show = async () => {
    setError(null)
    setOpening(true)
    try {
      const value = await bots.systemInstructions!(bot.id)
      setLoaded(value)
      setDraft(value.text)
      setElsewhere(null)
    } catch (cause) {
      if (isBotsFullNeeded(cause)) setRefused(true)
      else setError(errorText(cause))
    } finally {
      setOpening(false)
    }
  }
  const close = () => { setDraft(null); setBusy(null); setError(null); setElsewhere(null) }
  // Cancel, the backdrop and Back wait while a save or reset is on its way, so its answer never lands in a closed sheet.
  const dismiss = () => { if (!busy) close() }
  const send = async (text: string | null, kind: 'save' | 'reset') => {
    if (!bots.setSystemInstructions) return
    setBusy(kind)
    setError(null)
    setElsewhere(null)
    try {
      // Sent with the text it was opened on: one changed elsewhere since is refused, never overwritten.
      const next = await bots.setSystemInstructions(bot.id, text, loaded?.revision)
      setLoaded(next)
      if (kind === 'reset') { setDraft(next.text); setBusy(null) } else close()
    } catch (cause) {
      setBusy(null)
      if (cause instanceof BotStaleError) setElsewhere('stale')
      else if (isUncertainOutcome(cause)) setElsewhere('unconfirmed')
      else setError(errorText(cause))
    }
  }

  const tooLong = open && botSystemTextSize(draft) > loaded.maxBytes
  // After a stale refusal a save would be refused again: the person sees the current text first.
  const canSave = open && !busy && elsewhere !== 'stale' && Boolean(draft.trim()) && !tooLong && draft !== loaded.text && Boolean(bots.setSystemInstructions)

  return (
    <>
      <button type="button" className="bot-sysinstr-entry" onClick={() => void show()} aria-haspopup="dialog" disabled={Boolean(blocked) || opening}
        aria-label={blocked ? `System instructions: ${blocked}` : undefined}>
        <span>System instructions</span>
        {bot.systemEdited && <span className="bot-sysinstr-mark" title={bot.systemEdited === 'behind' ? BEHIND_TIP : EDITED_TIP}>Edited</span>}
        {opening ? <Spinner size={12} /> : <Pencil size={12} aria-hidden />}
      </button>
      {blocked && <p className="bot-sysinstr-note">{blocked}</p>}
      {error && !open && <p className="bot-file-ask__refused" role="alert">{error}</p>}
      <Sheet
        open={open}
        title="System instructions"
        onClose={dismiss}
        dismissible={busy === null}
        footer={loaded && (
          <div className="bot-sysinstr-footer">
            <Button variant="ghost" busy={busy === 'reset'} disabled={!loaded.edited || busy !== null || elsewhere === 'stale'} onClick={() => void send(null, 'reset')}>Reset to default</Button>
            <span className="bot-sysinstr-footer__spacer" />
            <Button variant="ghost" disabled={busy !== null} onClick={dismiss}>Cancel</Button>
            <Button variant="primary" busy={busy === 'save'} disabled={!canSave} onClick={() => void send(draft, 'save')}>{busy === 'save' ? 'Saving…' : 'Save'}</Button>
          </div>
        )}
      >
        {/* Still drawn while the sheet slides away. */}
        {loaded && (
          <div className="bot-sysinstr-sheet">
            <p className="bot-sysinstr-warning"><AlertTriangle size={14} aria-hidden />Changing these can break how the bot works.</p>
            <textarea className="bot-sysinstr-field" aria-label={`${bot.name}'s system instructions`} spellCheck={false}
              value={draft ?? loaded.text} disabled={busy !== null || !open} aria-invalid={tooLong || undefined} onChange={(event) => setDraft(event.target.value)} />
            <p className="bot-about__empty">
              {loaded.edited ? (loaded.behind ? BEHIND_TIP : EDITED_TIP) : 'What Mousse tells it in its chat. Your edit applies to its chat from its next message.'}
            </p>
            {tooLong && <p className="bot-file-ask__refused" role="alert">Too long to save: shorten it.</p>}
            {elsewhere && (
              <div className="bot-sysinstr-changed" role="alert">
                <p className="bot-file-ask__refused">{elsewhere === 'stale' ? SYSTEM_TEXT_CHANGED : SYSTEM_TEXT_UNCONFIRMED}</p>
                <span className="bot-ask-buttons">
                  <button type="button" disabled={opening} onClick={() => void show()}>See the current text</button>
                </span>
              </div>
            )}
            {error && <p className="bot-file-ask__refused" role="alert">{error}</p>}
          </div>
        )}
      </Sheet>
    </>
  )
}
