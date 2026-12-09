// A folder on the bot's computer, picked by browsing that computer's folders (`folders.browse`), after the desktop's
// RemoteProjectDialog. Only a folder the computer listed is picked: no path is typed here, so the phone sends back only
// a path it read from that computer. The computer decides whether it takes the folder; its refusal shows here and the
// sheet stays open for another pick.
import { useEffect, useRef, useState } from 'react'
import type { BotFolderList } from '../../connection/bots'
import { Sheet } from '../components/Sheet'
import { ArrowUp, Folder } from '../components/icons'
import { Button, ListRow, Notice, Spinner } from '../components/primitives'

const errorText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Something went wrong.')

export function BotFolderSheet({ open, title, computerName, submitLabel, busyLabel = 'Saving…', hint = 'Open a folder to save in it.', browse, onSubmit, onClose }: {
  open: boolean
  title: string
  computerName?: string
  submitLabel: string
  /** The button while the computer takes the folder. */
  busyLabel?: string
  /** What to do before a folder is open. */
  hint?: string
  /** The computer's folders: its starting places without a path, else the folders in it. */
  browse(path?: string): Promise<BotFolderList>
  /** Resolves with the refusal to show, or nothing once the folder is taken. */
  onSubmit(path: string): Promise<string | undefined>
  onClose(): void
}) {
  const [view, setView] = useState<BotFolderList>()
  const [loading, setLoading] = useState(false)
  const [browseError, setBrowseError] = useState<string>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  // Only the latest folder asked for is shown: a slow answer for one tapped before does not replace it.
  const asked = useRef(0)
  const where = computerName ?? 'the computer'

  const openFolder = async (path?: string) => {
    const ask = ++asked.current
    setLoading(true)
    setBrowseError(undefined)
    setError(undefined)
    try {
      const next = await browse(path)
      if (ask === asked.current) setView(next)
    } catch (cause) {
      // A failed read keeps the folder shown before, so browsing goes on from there.
      if (ask === asked.current) setBrowseError(errorText(cause))
    } finally {
      if (ask === asked.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setView(undefined)
    setError(undefined)
    void openFolder()
    // From the computer's starting places each time it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const picked = view?.path ?? undefined
  const submit = async () => {
    if (!picked || busy || loading) return
    setBusy(true)
    setError(undefined)
    try {
      const refusal = await onSubmit(picked)
      if (refusal) setError(refusal)
      else onClose()
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet
      open={open}
      title={title}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <Button variant="primary" disabled={!picked || busy || loading} onClick={() => void submit()}>
          {busy ? <><Spinner size={14} /> {busyLabel}</> : submitLabel}
        </Button>
      }
    >
      <div className="bot-folder-sheet" aria-busy={loading || busy}>
        <p className="bot-folder-sheet__where">{picked ? `In ${picked}` : `Folders on ${where}`}</p>
        {browseError && <Notice tone="info">{browseError}</Notice>}
        {!view && loading && <div className="bot-folder-sheet__loading"><Spinner size={16} label="Loading folders" /></div>}
        {view && (
          <div className="m-list" role="list" aria-label={`Folders on ${where}`}>
            {view.parent && (
              <div role="listitem"><ListRow leading={<ArrowUp size={18} />} title=".." detail={view.parent} disabled={busy} onClick={() => void openFolder(view.parent!)} /></div>
            )}
            {view.folders.map((folder) => (
              <div role="listitem" key={folder.path}>
                <ListRow leading={<Folder size={18} />} title={folder.name} disabled={busy} onClick={() => void openFolder(folder.path)} />
              </div>
            ))}
            {!loading && view.folders.length === 0 && <p className="bot-folder-sheet__empty">No folders here</p>}
          </div>
        )}
        {!picked && view && <p className="bot-folder-sheet__hint">{hint}</p>}
        {error && <Notice>{error}</Notice>}
      </div>
    </Sheet>
  )
}
