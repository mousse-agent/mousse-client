// The Files part of a bot's Sandbox settings (desktop renderer/components/bots/BotFileAccessSection.tsx): what the bot
// reaches of the owner's files on its computer. Its files and working folders (always read and write), each granted
// folder or the whole computer with Read only or Read and write and Remove, folders no longer there as Unavailable,
// Add folder… (picked by browsing that computer's folders) and Whole computer, both Read only to start, then what its
// commands reach. Every change is sent under the revision shown; one made elsewhere meanwhile shows what holds now,
// with one line saying so.
import { useCallback, useEffect, useState } from 'react'
import {
  BOT_CHANGE_UNCONFIRMED,
  BotStaleError,
  isUncertainOutcome,
  type BotFileAccessChange,
  type BotFileAccessEntry,
  type BotFileAccessLevel,
  type BotFileAccessView,
  type ComputerBots,
  type ListBot,
} from '../../connection/bots'
import { FolderPlus, Monitor, X } from '../components/icons'
import { Segmented } from '../components/primitives'
import { BotFolderSheet } from './BotFolderSheet'
import { fileAccessWords } from './botAsks'

const errorText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Something went wrong.')

const ACCESS_OPTIONS: Array<{ value: BotFileAccessLevel; label: string }> = [
  { value: 'read', label: fileAccessWords('read') },
  { value: 'readWrite', label: fileAccessWords('readWrite') },
]

export function BotFileAccessSection({ bot, bots }: { bot: ListBot; bots: ComputerBots }) {
  const [view, setView] = useState<BotFileAccessView>()
  const [note, setNote] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)

  const load = useCallback(async () => {
    if (!bots.fileAccess) return
    // A failed read leaves what was shown; with nothing shown, the section stays away.
    try { setView(await bots.fileAccess(bot.id)) } catch { /* nothing to show */ }
  }, [bots, bot.id])
  useEffect(() => { void load() }, [load])

  /** The owner's change at the revision shown. Resolves to why it failed, or nothing once it is made. */
  const change = async (next: BotFileAccessChange): Promise<string | undefined> => {
    if (!view || busy || !bots.setFileAccess) return undefined
    setBusy(true)
    setNote(undefined)
    let failed: string | undefined
    let reread = false
    try {
      setView(await bots.setFileAccess(bot.id, next, view.revision))
    } catch (error) {
      const uncertain = isUncertainOutcome(error)
      reread = error instanceof BotStaleError || uncertain
      failed = uncertain ? BOT_CHANGE_UNCONFIRMED : errorText(error)
      setNote(failed)
    } finally {
      setBusy(false)
    }
    // Someone changed it meanwhile, or the computer didn't confirm the change: what it is now shows, and the next change
    // goes under its revision there.
    if (reread) await load()
    return failed
  }

  if (!view) return null
  const off = busy || !bots.setFileAccess
  return (
    <div className="bot-file-access" data-testid="bot-file-access" aria-busy={busy || undefined}>
      {view.entries.map((entry) => (
        <FileAccessRow key={`${entry.kind}:${entry.path}`} entry={entry} off={off}
          onAccess={(access) => void change({ access: { path: entry.kind === 'wholeComputer' ? 'wholeComputer' : entry.path, access } })}
          onRemove={() => void change({ remove: entry.kind === 'wholeComputer' ? 'wholeComputer' : entry.path })} />
      ))}
      {!view.wholeComputer && (
        <div className="bot-file-access__add bot-ask-buttons">
          <button type="button" disabled={off || !bots.folders} onClick={() => setPicking(true)}>
            <span className="bot-file-access__button"><FolderPlus size={14} aria-hidden />Add folder…</span>
          </button>
          <button type="button" disabled={off} onClick={() => void change({ add: { path: view.platform === 'win32' ? 'C:\\' : '/', scope: 'wholeComputer', access: 'read' } })}>
            <span className="bot-file-access__button"><Monitor size={14} aria-hidden />Whole computer</span>
          </button>
        </div>
      )}
      {!view.wholeComputer && <small className="bot-sandbox-item__note">Read only to start. Mousse’s own data stays closed.</small>}
      {view.commandLines.length > 0 && (
        <div className="bot-file-access__commands">
          {view.commandLines.map((line) => <p key={line}>{line}</p>)}
        </div>
      )}
      {note && <p className="bot-file-access__note" role="status">{note}</p>}
      {bots.folders && (
        <BotFolderSheet
          open={picking}
          title={`Choose a folder on ${view.computer}`}
          computerName={view.computer}
          submitLabel="Choose"
          busyLabel="Choosing…"
          hint="Open a folder to choose it."
          browse={(path) => bots.folders!(path)}
          onSubmit={(path) => change({ add: { path, access: 'read' } })}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  )
}

/** One place the bot reaches: its name, then its access, or Read only / Read and write and Remove. */
function FileAccessRow({ entry, off, onAccess, onRemove }: {
  entry: BotFileAccessEntry
  off: boolean
  onAccess(access: BotFileAccessLevel): void
  onRemove(): void
}) {
  const own = entry.kind === 'files' || entry.kind === 'scratch'
  const name = entry.kind === 'files' ? 'Files folder' : entry.kind === 'scratch' ? 'Working folder' : entry.kind === 'wholeComputer' ? 'Whole computer' : entry.path
  const detail = own ? `${entry.path}. Always read and write.` : entry.kind === 'wholeComputer' ? "Everything your account reaches, except Mousse's own data." : undefined
  return (
    <div className={`bot-sandbox-item bot-file-access__row${entry.unavailable ? ' is-unavailable' : ''}`} data-testid="bot-file-access-row" data-kind={entry.kind}>
      <div className="bot-sandbox-item__line">
        <span className="bot-sandbox-item__title bot-file-access__name">{name}</span>
        {own && <span className="bot-sandbox-item__value">{fileAccessWords('readWrite')}</span>}
        {!own && entry.unavailable && <span className="bot-sandbox-item__value is-warn">Unavailable</span>}
        {!own && (
          <button type="button" className="bot-sandbox-remove" disabled={off} aria-label={`Remove ${name}`} title="Remove" onClick={onRemove}>
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
      {!own && !entry.unavailable && (
        <Segmented<BotFileAccessLevel> label={`${name}: access`} value={entry.access} options={ACCESS_OPTIONS} disabled={off}
          onChange={(next) => { if (next !== entry.access) onAccess(next) }} />
      )}
      {detail && <small className="bot-sandbox-item__note">{detail}</small>}
      {entry.unavailable && <small className="bot-sandbox-item__note">Not on this computer now, or another drive is under the same letter.</small>}
    </div>
  )
}
