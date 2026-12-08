import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { filesMessage, type ThreadFiles, type WorkspaceEntry, type WorkspacePreview } from '../../connection/workspaceFiles'
import { useComputer } from '../hooks/connection'
import { ChevronRight, FileCode, FileText, Folder, Image } from '../components/icons'
import { Button, Notice, Spinner, TopBar } from '../components/primitives'
import { ImageLightbox } from '../timeline/ImageLightbox'

const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif|svg|ico)$/i
const CODE = /\.(c|cc|cpp|cs|css|go|h|hpp|html?|java|js|json|jsx|kt|kts|lua|mjs|cjs|php|py|rb|rs|scss|sh|sql|swift|toml|ts|tsx|vue|xml|ya?ml|zig)$/i

/** The icon for an entry, by its kind and extension. */
function EntryIcon({ entry }: { entry: WorkspaceEntry }) {
  if (entry.directory) return <Folder size={22} />
  if (PICTURE.test(entry.name)) return <Image size={22} />
  if (CODE.test(entry.name)) return <FileCode size={22} />
  return <FileText size={22} />
}

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** A folder's entries, with Try again after a failure, as Mousse Mobile's WorkspaceFilesScreen. */
function FolderView({ files, threadId, path, onOpen }: { files: ThreadFiles; threadId: string; path: string; onOpen(entry: WorkspaceEntry): void }) {
  const [entries, setEntries] = useState<WorkspaceEntry[]>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setError(undefined)
    files.list(threadId, path).then(
      (listed) => { if (live) setEntries(listed) },
      (failure: unknown) => { if (live) setError(filesMessage(failure, 'Couldn’t open this folder.')) },
    )
    return () => { live = false }
  }, [files, threadId, path, attempt])

  if (error) {
    return (
      <div className="m-files__state" role="alert">
        <Folder size={28} aria-hidden="true" />
        <p>{error}</p>
        <Button variant="ghost" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>
      </div>
    )
  }
  if (!entries) return <div className="m-loading m-loading--late"><Spinner label="Loading files" /></div>
  if (!entries.length) {
    return (
      <div className="m-files__state">
        <Folder size={28} aria-hidden="true" />
        <p>This folder is empty.</p>
      </div>
    )
  }
  return (
    <ul className="m-files__list" aria-label={path ? nameOf(path) : 'Files'}>
      {entries.map((entry) => (
        <li key={entry.path}>
          <button type="button" className="m-files__row" data-directory={entry.directory || undefined} onClick={() => onOpen(entry)}>
            <span className="m-files__icon" aria-hidden="true"><EntryIcon entry={entry} /></span>
            <span className="m-files__name">{entry.name}</span>
            {entry.directory && <ChevronRight size={18} className="m-files__chevron" aria-hidden="true" />}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** A picture's bytes as an address the page can show, released when it is no longer shown. */
function usePictureUrl(preview: WorkspacePreview | undefined): string | undefined {
  const url = useMemo(() => {
    if (preview?.kind !== 'image' || typeof URL.createObjectURL !== 'function') return undefined
    return URL.createObjectURL(new Blob([preview.bytes as BlobPart], { type: preview.mimeType }))
  }, [preview])
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  return url
}

/** A file: its text with line numbers, or its picture (tap to view it full screen). */
function FileView({ files, threadId, path }: { files: ThreadFiles; threadId: string; path: string }) {
  const [preview, setPreview] = useState<WorkspacePreview>()
  const [error, setError] = useState<string>()
  const [viewing, setViewing] = useState(false)
  useEffect(() => {
    let live = true
    files.preview(threadId, path).then(
      (read) => { if (live) setPreview(read) },
      (failure: unknown) => { if (live) setError(filesMessage(failure, 'Couldn’t open this file.')) },
    )
    return () => { live = false }
  }, [files, threadId, path])
  const url = usePictureUrl(preview)
  const name = nameOf(path)
  const lines = useMemo(() => (preview?.kind === 'text' ? preview.content.split(/\r?\n/) : []), [preview])

  if (error) {
    return (
      <div className="m-files__state" role="alert">
        <FileText size={28} aria-hidden="true" />
        <p>{error}</p>
      </div>
    )
  }
  if (!preview) return <div className="m-loading m-loading--late"><Spinner label="Loading file" /></div>
  if (preview.kind === 'image') {
    return (
      <div className="m-files__picture">
        <button type="button" aria-label={`Open picture ${name}`} onClick={() => setViewing(true)}>
          <img src={url} alt={name} onError={() => setError('Couldn’t display this image.')} />
        </button>
        {viewing && <ImageLightbox src={url} name={name} onClose={() => setViewing(false)} />}
      </div>
    )
  }
  // Two columns that scroll together: the numbers, right-aligned to the widest, and the text, unwrapped.
  return (
    <div className="m-files__text" role="region" aria-label={name} tabIndex={0}>
      <pre className="m-files__gutter" aria-hidden="true">{lines.map((_, index) => index + 1).join('\n')}</pre>
      <pre className="m-files__code">{lines.join('\n')}</pre>
    </div>
  )
}

export interface FilesPanelProps {
  nodeId: string
  threadId: string
  /** The folder shown ('' for the thread's own), or the folder of `file`. */
  path?: string
  file?: string
  /** The page's own buttons for its title bar. */
  leading: ReactNode
  trailing?: ReactNode
  /** Opens a folder (`file` absent) or a file, as a step of its own. */
  onOpen(path: string, file?: string): void
}

/**
 * The files of a thread's folder on its computer, as Mousse Mobile's Files screen, in a panel of the thread's page
 * (ThreadPanels.tsx): a folder's entries, folders first when the computer sorts them so; a folder opens as a step of
 * its own and a file shows its text or picture. Back (the button or Android's) goes up one step. The bar names what
 * is shown, with the folder it is in under it.
 */
export function FilesPanel({ nodeId, threadId, path = '', file, leading, trailing, onOpen }: FilesPanelProps) {
  const { session, link, error: linkError, store } = useComputer(nodeId)
  const files = session?.files
  const shown = file ?? path
  const title = shown ? nameOf(shown) : 'Files'
  const subtitle = shown.includes('/') ? shown.slice(0, shown.lastIndexOf('/')) : undefined
  const open = (entry: WorkspaceEntry) => (entry.directory ? onOpen(entry.path) : onOpen(path, entry.path))

  let body
  if (!session && link === 'removed') body = <Notice>This computer removed this phone.</Notice>
  else if (!session && (link === 'error' || link === 'closed')) {
    body = (
      <div className="m-files__state">
        <Notice>{linkError ? `Lost the connection to the computer: ${linkError}` : 'Lost the connection to the computer.'}</Notice>
        <Button onClick={() => store.retry()}>Try again</Button>
      </div>
    )
  } else if (!session) body = <div className="m-loading"><Spinner label="Connecting" /><span>Connecting…</span></div>
  else if (!files) body = <Notice>This computer does not offer its files to phones.</Notice>
  else if (file) body = <FileView files={files} threadId={threadId} path={file} />
  else body = <FolderView files={files} threadId={threadId} path={path} onOpen={open} />

  return (
    <div className="m-screen m-files">
      <TopBar leading={leading} title={title} subtitle={subtitle} trailing={trailing} />
      <div className={file ? 'm-files__body m-files__body--file' : 'm-files__body'} data-overscroll="">{body}</div>
    </div>
  )
}
