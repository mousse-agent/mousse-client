// An open ask as quick replies under the bot's bubble, ported from
// mousse/src/renderer/components/bots/BotAskReplies.tsx: Allow (or Allow once and Allow Full commands for one
// destructive command), Not now, and Details when there is more to read. A memory export ask's Allow picks a folder on
// the bot's computer first (BotFolderSheet), and saves the memory there.
import { useState } from 'react'
import type { BotAskAnswer, BotAskCard } from '../../connection/bots'
import type { FolderList } from '../../connection/folders'
import { BotFolderSheet } from './BotFolderSheet'

/** How a memory export ask is answered from here: the bot's computer's folders, and the save into one. */
export interface BotExportFolder {
  /** The bot's computer, by name. */
  computerName?: string
  botName: string
  browse(path?: string): Promise<FolderList>
  /** Saves the memory in `dir` and allows the ask; resolves to why it was refused, or nothing once it is saved. */
  save(dir: string): Promise<string | undefined>
}

export function BotAskReplies({ botName, ask, onAnswer, exportTo }: {
  botName: string
  ask: BotAskCard
  /** Returns a refusal reason string if Allow was refused by the computer (e.g. "Allow this on the computer."). */
  onAnswer(answer: BotAskAnswer): Promise<string | undefined | void> | void
  /** A memory export ask: Allow picks a folder on the bot's computer. Absent where this phone can't pick one there. */
  exportTo?: BotExportFolder
}) {
  const [busy, setBusy] = useState(false)
  const [details, setDetails] = useState(false)
  const [refused, setRefused] = useState<string | undefined>()
  const [picking, setPicking] = useState(false)
  const exporting = ask.kind === 'export_memory'
  const answer = async (choice: BotAskAnswer) => {
    if (choice !== 'not_now' && exporting && exportTo) {
      setPicking(true)
      return
    }
    setBusy(true)
    try {
      const why = await onAnswer(choice)
      if (choice !== 'not_now' && typeof why === 'string') setRefused(why)
    } finally {
      setBusy(false)
    }
  }
  const allowOff = exporting && !exportTo
    ? 'Answer this on the computer: it needs a folder there.'
    : ask.loading
      ? 'Its tools are still loading'
      : refused
  const more = Boolean(ask.note || ask.tip || ask.details?.items.length)
  return (
    <div className="bot-ask-replies" role="group" aria-label={`${botName} wants to ${ask.title}`}>
      <div className="bot-ask-buttons">
        {ask.once && <button type="button" className="is-primary" disabled={busy || allowOff !== undefined} title={allowOff} onClick={() => void answer('allow_once')}>Allow once</button>}
        <button type="button" className={ask.once ? undefined : 'is-primary'} disabled={busy || allowOff !== undefined} title={allowOff ?? (ask.once ? 'Run any command without asking' : undefined)} onClick={() => void answer('allow')}>
          {ask.once ? 'Allow Full commands' : 'Allow'}
        </button>
        <button type="button" disabled={busy} onClick={() => void answer('not_now')}>Not now</button>
        {more && <button type="button" aria-expanded={details} onClick={() => setDetails((open) => !open)}>Details</button>}
      </div>
      {allowOff && <p className="bot-ask-refusal" role="note">{allowOff}</p>}
      {details && (
        <div className="bot-ask-details">
          {ask.note && <p title={ask.tip}>{ask.note}</p>}
          {!ask.note && ask.tip && <p>{ask.tip}</p>}
          {ask.details && ask.details.items.length > 0 && <p>{ask.details.summary}: {ask.details.items.join(', ')}</p>}
          {ask.details?.more && <p>{ask.details.more}</p>}
        </div>
      )}
      {exportTo && (
        <BotFolderSheet
          open={picking}
          title={exportTo.computerName ? `Save ${exportTo.botName}’s memory on ${exportTo.computerName}` : `Save ${exportTo.botName}’s memory`}
          computerName={exportTo.computerName}
          submitLabel="Save here"
          browse={exportTo.browse}
          onSubmit={exportTo.save}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  )
}
