import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { downloadLimit, filesMessage, type ThreadFiles, type WorkspaceEntry, type WorkspacePreview } from '../../connection/workspaceFiles'
import { useComputer, useComputers } from '../hooks/connection'
import { useLongPress } from '../hooks/useLongPress'
import { ChevronRight, Copy, Download, FileCode, FileText, Folder, Image, X } from '../components/icons'
import { Button, IconButton, Notice, Spinner, TopBar } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { fetchReplyFile, fileSizeText, replyFileFailureLine, shareReplyFile, stopReplyFile, useReplyFile, type ReplyFileFailure } from '../lib/replyFiles'
import { ImageLightbox } from '../timeline/ImageLightbox'
import { copyText } from '../timeline/actions'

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
const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

// ------------------------------------------------------------------------------------------------ Folder

function FileRow({ entry, onOpen, onHold }: { entry: WorkspaceEntry; onOpen(entry: WorkspaceEntry): void; onHold?(entry: WorkspaceEntry): void }) {
  // Holding a file offers its actions; a folder has none. A finger that moves is a scroll or a swipe, never a hold.
  const hold = useLongPress(!entry.directory && onHold ? () => onHold(entry) : undefined)
  return (
    <button
      type="button"
      className="m-files__row"
      data-directory={entry.directory || undefined}
      aria-keyshortcuts={!entry.directory && onHold ? 'Shift+F10' : undefined}
      onClick={() => onOpen(entry)}
      {...hold}
    >
      <span className="m-files__icon" aria-hidden="true"><EntryIcon entry={entry} /></span>
      <span className="m-files__name">{entry.name}</span>
      {entry.directory && <ChevronRight size={18} className="m-files__chevron" aria-hidden="true" />}
    </button>
  )
}

/** A folder's entries, with Try again after a failure, as Mousse Mobile's WorkspaceFilesScreen. */
function FolderView({ files, threadId, path, onOpen, onHold }: { files: ThreadFiles; threadId: string; path: string; onOpen(entry: WorkspaceEntry): void; onHold?(entry: WorkspaceEntry): void }) {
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
        <li key={entry.path}><FileRow entry={entry} onOpen={onOpen} {...(onHold ? { onHold } : {})} /></li>
      ))}
    </ul>
  )
}

// ------------------------------------------------------------------------------------------------ File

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

// ------------------------------------------------------------------------------------------------ Download

/** Why a download failed, in a line: the computer's limits say why a file is too large or refused. */
export function downloadFailureLine(reason: ReplyFileFailure, path: string, computer: string): string {
  if (reason === 'too_large') return `This file is larger than the ${downloadLimit(path)} ${computer} sends to phones. Get it on ${computer}.`
  if (reason === 'refused') return `${computer} sends files of this kind to phones only as text, and this one isn’t text. Get it on ${computer}.`
  return `Couldn’t download it: ${replyFileFailureLine(reason, computer)}.`
}

/**
 * One download at a time from this screen: the whole file comes from the computer in pieces with its progress and a
 * Cancel, is saved to the phone (the app's storage, as a reply's files are: replyFiles.ts), then the share sheet offers
 * it (save to Downloads, open in another app). Leaving the screen stops it.
 */
function useDownload(files: ThreadFiles | undefined, nodeId: string, threadId: string, computer: string) {
  // A fresh key each time the screen opens: the file may have changed on the computer since.
  const [opened] = useState(() => Date.now())
  const [path, setPath] = useState<string>()
  const keyOf = useCallback((file: string) => `files\n${nodeId}\n${threadId}\n${file}\n${opened}`, [nodeId, threadId, opened])
  const key = path ? keyOf(path) : ''
  const load = useReplyFile(key)
  const [problem, setProblem] = useState<string>()
  const live = useRef(true)
  const running = useRef<string>()
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      if (running.current) stopReplyFile(running.current)
    }
  }, [])
  const download = files?.download?.bind(files)

  const start = useCallback(async (file: string) => {
    if (!download) return
    const fileKey = keyOf(file)
    if (running.current && running.current !== fileKey) stopReplyFile(running.current)
    setPath(file)
    setProblem(undefined)
    running.current = fileKey
    const end = await fetchReplyFile(fileKey, { name: nameOf(file), size: 0 }, (sink, signal) => download(threadId, file, sink, signal))
    if (running.current === fileKey) running.current = undefined
    if (!live.current) return
    if (end.step === 'failed') {
      if (end.reason !== 'cancelled') setProblem(downloadFailureLine(end.reason, file, computer))
      return
    }
    if (end.step !== 'ready') return
    try {
      await shareReplyFile(nameOf(file), end)
    } catch (error) {
      if (live.current) setProblem(error instanceof Error && error.message ? error.message : 'This file couldn’t be shared on this phone.')
    }
  }, [download, keyOf, threadId, computer])

  const cancel = useCallback(() => { if (key) stopReplyFile(key) }, [key])
  const reading = load.step === 'reading' ? load : undefined
  const percent = reading ? Math.min(100, Math.floor((reading.received / Math.max(1, reading.size)) * 100)) : 0
  const name = path ? nameOf(path) : ''
  const status = reading ? (
    <div className="m-files__download" role="status">
      <span>{reading.size ? `Downloading ${name} · ${percent}% · ${fileSizeText(reading.received)} of ${fileSizeText(reading.size)}` : `Downloading ${name}…`}</span>
      <span className="m-files__download-bar" role="progressbar" aria-label={`Downloading ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <span style={{ width: `${percent}%` }} />
      </span>
    </div>
  ) : problem ? <div className="m-files__download"><Notice>{problem}</Notice></div> : null
  return { offered: Boolean(download), start, cancel, reading: reading ? { path: path!, percent } : undefined, status }
}

// ------------------------------------------------------------------------------------------------ Panel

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
 * its own and a file shows its text or picture. Back (the button or Android's) goes up one step.
 * The title bar names what is shown, with the folder it is in under it; a file's Download sits on a bar at
 * the bottom, within the thumb's reach. Holding a file in a folder offers Download and Copy path.
 */
export function FilesPanel({ nodeId, threadId, path = '', file, leading, trailing, onOpen }: FilesPanelProps) {
  const { session, link, error: linkError, store } = useComputer(nodeId)
  const files = session?.files
  const computers = useComputers()
  const computerName = computers.data?.find((entry) => entry.nodeId === nodeId)?.name ?? 'the computer'
  const shown = file ?? path
  const title = shown ? nameOf(shown) : 'Files'
  const subtitle = shown.includes('/') ? shown.slice(0, shown.lastIndexOf('/')) : undefined
  const open = (entry: WorkspaceEntry) => (entry.directory ? onOpen(entry.path) : onOpen(path, entry.path))
  const download = useDownload(files, nodeId, threadId, computerName)
  const [held, setHeld] = useState<WorkspaceEntry>()
  const [copied, setCopied] = useState<string>()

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
  else body = <FolderView files={files} threadId={threadId} path={path} onOpen={open} onHold={setHeld} />

  // The bottom bar: a file's options and its Download; a folder only while a download from it runs or failed.
  const reading = download.reading
  const downloadButton = file && download.offered && files ? (
    reading?.path === file
      ? <IconButton label={`Cancel downloading ${nameOf(file)}, ${reading.percent}%`} onClick={download.cancel}><X size={20} /></IconButton>
      : <IconButton label={`Download ${nameOf(file)}`} onClick={() => void download.start(file)}><Download size={20} /></IconButton>
  ) : !file && reading
    ? <IconButton label={`Cancel downloading ${nameOf(reading.path)}, ${reading.percent}%`} onClick={download.cancel}><X size={20} /></IconButton>
    : undefined
  const bar = downloadButton || download.status || copied ? (
    <div className="m-files-bar-wrap">
      {download.status}
      {copied && !download.status && <div className="m-files__download" role="status">{copied}</div>}
      {downloadButton && (
        <div className="m-files-bar" role="toolbar" aria-label={file ? `${nameOf(file)} options` : 'Download'}>
          <div className="m-files-bar__pills" />
          {downloadButton}
        </div>
      )}
    </div>
  ) : null

  return (
    <div className="m-screen m-files">
      <TopBar leading={leading} title={title} subtitle={subtitle} trailing={trailing} />
      <div className={file ? 'm-files__body m-files__body--file' : 'm-files__body'} data-overscroll="" data-bar={bar ? '' : undefined}>{body}</div>
      {bar}
      <Sheet open={Boolean(held)} title={held?.name ?? ''} onClose={() => setHeld(undefined)}>
        <div className="m-options" role="menu" aria-label={held ? `${held.name} actions` : 'File actions'}>
          {download.offered && (
            <button type="button" role="menuitem" className="m-option" onClick={() => { const entry = held!; setHeld(undefined); void download.start(entry.path) }}>
              <span className="m-option__leading"><Download size={18} aria-hidden="true" /></span>
              <span className="m-option__body"><span className="m-option__title">Download</span><span className="m-option__detail">Save it to this phone, or open it in another app</span></span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="m-option"
            onClick={() => {
              const entry = held!
              setHeld(undefined)
              void copyText(entry.path).then((done) => {
                setCopied(done ? `Copied ${entry.path}` : 'Couldn’t copy the path.')
                window.setTimeout(() => setCopied(undefined), 2500)
              })
            }}
          >
            <span className="m-option__leading"><Copy size={18} aria-hidden="true" /></span>
            <span className="m-option__body"><span className="m-option__title">Copy path</span><span className="m-option__detail">{held?.path}</span></span>
          </button>
        </div>
      </Sheet>
    </div>
  )
}
