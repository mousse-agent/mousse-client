import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { downloadLimit, filesMessage, type ThreadFiles, type WorkspaceEntry, type WorkspacePreview } from '../../connection/workspaceFiles'
import { useComputer, useComputers } from '../hooks/connection'
import { useLongPress } from '../hooks/useLongPress'
import { ChevronRight, Copy, Download, Eye, FileCode, FileText, Folder, Image, LineNumbers, SourceCode, TextWrap, X } from '../components/icons'
import { Button, IconButton, Notice, Spinner, TopBar } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { fetchReplyFile, fileSizeText, replyFileFailureLine, shareReplyFile, stopReplyFile, useReplyFile, type ReplyFileFailure } from '../lib/replyFiles'
import { useFileViewPrefs, type FileViewPrefs } from '../lib/fileViewPrefs'
import { ImageLightbox } from '../timeline/ImageLightbox'
import { Markdown, MarkdownImageRenderer, MarkdownLinkOpener } from '../timeline/Markdown'
import { copyText } from '../timeline/actions'
import { dismissToastByKey, showToast } from '../toast/toastStore'
import { useToastFloor } from '../toast/ToastHost'

const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif|svg|ico)$/i
const CODE = /\.(c|cc|cpp|cs|css|go|h|hpp|html?|java|js|json|jsx|kt|kts|lua|mjs|cjs|php|py|rb|rs|scss|sh|sql|swift|toml|ts|tsx|vue|xml|ya?ml|zig)$/i
const MARKDOWN = /\.(md|markdown|mdx)$/i
const SVG = /\.svg$/i
/** Pictures the computer reads as bytes (`ThreadFiles.preview`); an SVG comes as its text and is drawn from that. */
const BITMAP = /\.(png|jpe?g|gif|webp|bmp|avif)$/i

/** The icon for an entry, by its kind and extension. */
function EntryIcon({ entry }: { entry: WorkspaceEntry }) {
  if (entry.directory) return <Folder size={22} />
  if (PICTURE.test(entry.name)) return <Image size={22} />
  if (CODE.test(entry.name)) return <FileCode size={22} />
  return <FileText size={22} />
}

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

/** How a file shows: rendered Markdown, a drawn SVG, a picture, or text. */
export type FileKind = 'markdown' | 'svg' | 'image' | 'text'
export function fileKindOf(path: string): FileKind {
  if (MARKDOWN.test(path)) return 'markdown'
  if (SVG.test(path)) return 'svg'
  if (BITMAP.test(path)) return 'image'
  return 'text'
}

/**
 * A link or image of a Markdown file, as a path in the thread's folder: relative to the file's own folder, or to the
 * thread's folder when it starts with `/`. Undefined for a web address or anything else outside the folder.
 */
export function resolveFilePath(folder: string, href: string): string | undefined {
  if (!href || href.startsWith('#') || href.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(href)) return undefined
  let target = href.replace(/[?#].*$/, '')
  try {
    target = decodeURIComponent(target)
  } catch {
    return undefined
  }
  const parts = target.startsWith('/') ? [] : folder.split('/').filter(Boolean)
  for (const part of target.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return undefined
      parts.pop()
    } else parts.push(part)
  }
  return parts.length ? parts.join('/') : undefined
}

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

/** An address the page can show bytes or an SVG's text at, released when it is no longer shown. */
function useBlobUrl(content: Uint8Array | string | undefined, type: string): string | undefined {
  const url = useMemo(() => {
    if (content === undefined || typeof URL.createObjectURL !== 'function') return undefined
    return URL.createObjectURL(new Blob([content as BlobPart], { type }))
  }, [content, type])
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  return url
}

/**
 * A picture fitted to the width, on a checkerboard so a transparent one shows; a tap opens it full screen. An SVG
 * comes here only as an `<img>` of a `blob:` address: drawn that way it runs no script and loads nothing.
 */
function Picture({ url, name, onError }: { url: string | undefined; name: string; onError(): void }) {
  const [viewing, setViewing] = useState(false)
  return (
    <div className="m-files__picture">
      <button type="button" className="m-files__checker" aria-label={`Open picture ${name}`} onClick={() => setViewing(true)}>
        <img src={url} alt={name} onError={onError} />
      </button>
      {viewing && <ImageLightbox src={url} name={name} onClose={() => setViewing(false)} />}
    </div>
  )
}

/** A file's text: line numbers beside the lines if wanted, long lines wrapped or scrolling sideways. */
function TextLines({ content, name, wrap, numbers }: { content: string; name: string; wrap: boolean; numbers: boolean }) {
  const lines = useMemo(() => content.split(/\r?\n/), [content])
  const region = { role: 'region', 'aria-label': name, tabIndex: 0 } as const
  // Wrapped with numbers: a row a line, so each number stays beside the start of its line.
  if (wrap && numbers) {
    return (
      <div className="m-files__text" data-wrap="" {...region}>
        <div className="m-files__rows">
          {lines.map((line, index) => (
            <div key={index} className="m-files__line">
              <span className="m-files__no" aria-hidden="true">{index + 1}</span>
              <span className="m-files__code">{line || ' '}</span>
            </div>
          ))}
        </div>
      </div>
    )
  }
  // Otherwise two columns that scroll together: the numbers, right-aligned to the widest, and the text.
  return (
    <div className="m-files__text" data-wrap={wrap || undefined} {...region}>
      {numbers && <pre className="m-files__gutter" aria-hidden="true">{lines.map((_, index) => index + 1).join('\n')}</pre>}
      <pre className="m-files__code">{lines.join('\n')}</pre>
    </div>
  )
}

/** A picture a Markdown file shows from the thread's folder, read through the Files calls. */
function FolderImage({ files, threadId, path, alt }: { files: ThreadFiles; threadId: string; path: string; alt: string }) {
  const [read, setRead] = useState<{ bytes: Uint8Array | string; type: string }>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    files.preview(threadId, path).then(
      (preview) => {
        if (!live) return
        if (preview.kind === 'image') setRead({ bytes: preview.bytes, type: preview.mimeType })
        else if (SVG.test(path)) setRead({ bytes: preview.content, type: 'image/svg+xml' })
        else setFailed(true)
      },
      () => { if (live) setFailed(true) },
    )
    return () => { live = false }
  }, [files, threadId, path])
  const url = useBlobUrl(read?.bytes, read?.type ?? '')
  const [viewing, setViewing] = useState(false)
  if (failed) return <span className="m-files__md-missing">{alt || nameOf(path)}</span>
  if (!url) return <span className="m-files__md-missing" aria-busy="true">{alt || nameOf(path)}</span>
  return (
    <span className="m-files__md-image">
      <button type="button" aria-label={`Open picture ${alt || nameOf(path)}`} onClick={() => setViewing(true)}>
        <img src={url} alt={alt} data-svg={SVG.test(path) || undefined} />
      </button>
      {viewing && <ImageLightbox src={url} name={alt || nameOf(path)} onClose={() => setViewing(false)} />}
    </span>
  )
}

/** A Markdown file as the transcript renders Markdown; its relative pictures and links lead into the thread's folder. */
function RenderedMarkdown({ files, threadId, path, content, wrap, onOpenPath }: {
  files: ThreadFiles
  threadId: string
  path: string
  content: string
  wrap: boolean
  onOpenPath(folder: string, file?: string): void
}) {
  const folder = folderOf(path)
  const renderImage = useCallback((image: { src: string; alt?: string }) => {
    const target = resolveFilePath(folder, image.src)
    return target ? <FolderImage files={files} threadId={threadId} path={target} alt={image.alt ?? ''} /> : undefined
  }, [files, threadId, folder])
  const openLink = useCallback((href: string) => {
    const target = resolveFilePath(folder, href)
    if (!target) return undefined
    return href.replace(/[?#].*$/, '').endsWith('/') ? () => onOpenPath(target) : () => onOpenPath(folderOf(target), target)
  }, [folder, onOpenPath])
  return (
    <div className="m-files__md" data-wrap={wrap || undefined} role="region" aria-label={nameOf(path)} tabIndex={0}>
      <MarkdownImageRenderer.Provider value={renderImage}>
        <MarkdownLinkOpener.Provider value={openLink}>
          <Markdown text={content} />
        </MarkdownLinkOpener.Provider>
      </MarkdownImageRenderer.Provider>
    </div>
  )
}

/** A file: rendered Markdown, a drawn SVG, a picture, or its text, as the bottom bar's choices say. */
function FileView({ files, threadId, path, prefs, onOpenPath }: { files: ThreadFiles; threadId: string; path: string; prefs: FileViewPrefs; onOpenPath(folder: string, file?: string): void }) {
  const [preview, setPreview] = useState<WorkspacePreview>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let live = true
    files.preview(threadId, path).then(
      (read) => { if (live) setPreview(read) },
      (failure: unknown) => { if (live) setError(filesMessage(failure, 'Couldn’t open this file.')) },
    )
    return () => { live = false }
  }, [files, threadId, path])
  const kind = fileKindOf(path)
  const name = nameOf(path)
  const svgText = kind === 'svg' && preview?.kind === 'text' ? preview.content : undefined
  const url = useBlobUrl(preview?.kind === 'image' ? preview.bytes : svgText, preview?.kind === 'image' ? preview.mimeType : 'image/svg+xml')
  const failedPicture = () => setError(kind === 'svg' ? 'Couldn’t draw this SVG. Its source is under Source.' : 'Couldn’t display this image.')

  if (error && !(kind === 'svg' && prefs.mode === 'source' && preview)) {
    return (
      <div className="m-files__state" role="alert">
        <FileText size={28} aria-hidden="true" />
        <p>{error}</p>
      </div>
    )
  }
  if (!preview) return <div className="m-loading m-loading--late"><Spinner label="Loading file" /></div>
  if (preview.kind === 'image') return <Picture url={url} name={name} onError={failedPicture} />
  if (kind === 'svg' && prefs.mode === 'shown') return <Picture url={url} name={name} onError={failedPicture} />
  if (kind === 'markdown' && prefs.mode === 'shown') {
    return <RenderedMarkdown files={files} threadId={threadId} path={path} content={preview.content} wrap={prefs.wrap} onOpenPath={onOpenPath} />
  }
  return <TextLines content={preview.content} name={name} wrap={prefs.wrap} numbers={prefs.numbers} />
}

// ------------------------------------------------------------------------------------------------ Download

/** Why a download of `path` failed, in a line that names it: the computer's limits say why a file is too large or refused. */
export function downloadFailureLine(reason: ReplyFileFailure, path: string, computer: string): string {
  const name = nameOf(path)
  if (reason === 'too_large') return `${name} is larger than the ${downloadLimit(path)} ${computer} sends to phones. Get it on ${computer}.`
  if (reason === 'refused') return `${computer} sends files of this kind to phones only as text, and ${name} isn’t text. Get it on ${computer}.`
  return `Couldn’t download ${name}: ${replyFileFailureLine(reason, computer)}.`
}

/** Failures a second try can mend: the computer was away, busy or slow, or the file changed while it came. */
const PASSING_FAILURES: ReadonlySet<ReplyFileFailure> = new Set(['offline', 'busy', 'no_answer', 'changed'])

/** The one toast a download's failure shows. */
const DOWNLOAD_TOAST = 'files-download'

/**
 * One download at a time from this screen: the whole file comes from the computer in pieces with its progress and a
 * Cancel, is saved to the phone (the app's storage, as a reply's files are: replyFiles.ts), then the share sheet offers
 * it (save to Downloads, open in another app). Leaving the screen stops it.
 *
 * A failure a second try can mend is a toast that names the file, with Retry for that file. One that a try won't change
 * (too large, not text, not shared) stays in the bottom bar with what to do instead, while that file or a folder shows.
 */
function useDownload(files: ThreadFiles | undefined, nodeId: string, threadId: string, computer: string, shown: string | undefined) {
  // A fresh key each time the screen opens: the file may have changed on the computer since.
  const [opened] = useState(() => Date.now())
  const [path, setPath] = useState<string>()
  const keyOf = useCallback((file: string) => `files\n${nodeId}\n${threadId}\n${file}\n${opened}`, [nodeId, threadId, opened])
  const key = path ? keyOf(path) : ''
  const load = useReplyFile(key)
  const live = useRef(true)
  const running = useRef<string>()
  // Retry runs while this screen is open, on the file its toast names.
  const startRef = useRef<(file: string) => Promise<void>>(async () => undefined)
  const problem = useCallback((message: string, retry?: string) => {
    showToast({
      key: DOWNLOAD_TOAST,
      tone: 'error',
      message,
      ...(retry === undefined ? {} : { action: { label: 'Retry', run: () => { if (live.current) void startRef.current(retry) } } }),
    })
  }, [])
  const [lasting, setLasting] = useState<{ path: string; message: string }>()
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      if (running.current) stopReplyFile(running.current)
      // Leaving the screen stops the download, and Retry with it.
      dismissToastByKey(DOWNLOAD_TOAST)
    }
  }, [])
  const download = files?.download?.bind(files)

  const start = useCallback(async (file: string) => {
    if (!download) return
    const fileKey = keyOf(file)
    if (running.current && running.current !== fileKey) stopReplyFile(running.current)
    setPath(file)
    dismissToastByKey(DOWNLOAD_TOAST)
    setLasting(undefined)
    running.current = fileKey
    const end = await fetchReplyFile(fileKey, { name: nameOf(file), size: 0 }, (sink, signal) => download(threadId, file, sink, signal))
    if (running.current === fileKey) running.current = undefined
    if (!live.current) return
    if (end.step === 'failed') {
      if (end.reason === 'cancelled') return
      const line = downloadFailureLine(end.reason, file, computer)
      if (PASSING_FAILURES.has(end.reason)) problem(line, file)
      else setLasting({ path: file, message: line })
      return
    }
    if (end.step !== 'ready') return
    try {
      await shareReplyFile(nameOf(file), end)
    } catch (error) {
      if (live.current) problem(`Couldn’t share ${nameOf(file)}: ${error instanceof Error && error.message ? error.message.replace(/\.$/, '') : 'this phone can’t share it'}.`)
    }
  }, [download, keyOf, threadId, computer, problem])
  startRef.current = start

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
  ) : lasting && (shown === undefined || shown === lasting.path) ? <div className="m-files__download"><Notice>{lasting.message}</Notice></div> : null
  return { offered: Boolean(download), start, cancel, reading: reading ? { path: path!, percent } : undefined, status }
}

// ------------------------------------------------------------------------------------------------ Bottom bar

/** A small filled pill of the bottom bar: an option, on or off (`pressed`). */
function Pill({ icon, label, pressed, onClick, word = true }: { icon: ReactNode; label: string; pressed: boolean; onClick(): void; word?: boolean }) {
  return (
    <button type="button" className="m-files-pill" aria-pressed={pressed} onClick={onClick}>
      <span className="m-files-pill__face" data-icon-only={word ? undefined : ''}>{icon}<span className={word ? undefined : 'm-sr-only'}>{label}</span></span>
    </button>
  )
}

/** The view's options for a file of `kind`: shown or source, Wrap, Line numbers. */
function ViewPills({ kind, prefs, onChange }: { kind: FileKind; prefs: FileViewPrefs; onChange(change: Partial<FileViewPrefs>): void }) {
  if (kind === 'image') return null
  const pair = kind === 'markdown' ? 'Rendered' : kind === 'svg' ? 'Preview' : undefined
  const source = !pair || prefs.mode === 'source'
  // A drawn SVG has no lines to wrap; rendered Markdown wraps its code blocks.
  const wraps = source || kind === 'markdown'
  return (
    <>
      {pair && (
        <div className="m-files-bar__pair" role="group" aria-label="View">
          {/* The pair names the side chosen; the other shows its icon (its name is still read out). */}
          <Pill icon={<Eye size={16} aria-hidden="true" />} label={pair} pressed={prefs.mode === 'shown'} word={prefs.mode === 'shown'} onClick={() => onChange({ mode: 'shown' })} />
          <Pill icon={<SourceCode size={16} aria-hidden="true" />} label="Source" pressed={prefs.mode === 'source'} word={prefs.mode === 'source'} onClick={() => onChange({ mode: 'source' })} />
        </div>
      )}
      {wraps && <Pill icon={<TextWrap size={16} aria-hidden="true" />} label="Wrap" pressed={prefs.wrap} onClick={() => onChange({ wrap: !prefs.wrap })} />}
      {source && <Pill icon={<LineNumbers size={16} aria-hidden="true" />} label="Lines" pressed={prefs.numbers} onClick={() => onChange({ numbers: !prefs.numbers })} />}
    </>
  )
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
 * its own and a file shows its text, picture or rendered Markdown. Back (the button or Android's) goes up one step.
 * The title bar names what is shown, with the folder it is in under it; a file's options and Download sit on a bar at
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
  const download = useDownload(files, nodeId, threadId, computerName, file)
  // Toasts sit just above the bottom bar while it shows.
  const barWrap = useRef<HTMLDivElement>(null)
  useToastFloor(barWrap)
  // The content scrolls clear of the bottom bar at the height the bar has now: a note or a download's progress makes it
  // taller (app.css reads --m-files-bar-h).
  const screenRef = useRef<HTMLDivElement>(null)
  const readBar = useCallback(() => {
    const root = screenRef.current
    const wrap = barWrap.current
    if (!root) return
    if (wrap) root.style.setProperty('--m-files-bar-h', `${Math.ceil(wrap.getBoundingClientRect().height)}px`)
    else root.style.removeProperty('--m-files-bar-h')
  }, [])
  useLayoutEffect(readBar)
  const [prefs, setPrefs] = useFileViewPrefs(file ?? '')
  const [held, setHeld] = useState<WorkspaceEntry>()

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
  else if (file) body = <FileView files={files} threadId={threadId} path={file} prefs={prefs} onOpenPath={onOpen} />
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
  const pills = file && files ? <ViewPills kind={fileKindOf(file)} prefs={prefs} onChange={setPrefs} /> : null
  const bar = pills || downloadButton || download.status ? (
    <div ref={barWrap} className="m-files-bar-wrap">
      {download.status}
      {(pills || downloadButton) && (
        <div className="m-files-bar" role="toolbar" aria-label={file ? `${nameOf(file)} options` : 'Download'}>
          <div className="m-files-bar__pills">{pills}</div>
          {downloadButton}
        </div>
      )}
    </div>
  ) : null
  // And again whenever the bar's size changes without a render (a line wrapping anew when the phone turns).
  const hasBar = Boolean(bar)
  useEffect(() => {
    const wrap = barWrap.current
    if (!hasBar || !wrap || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(readBar)
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [hasBar, readBar])

  return (
    <div ref={screenRef} className="m-screen m-files">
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
                showToast(done ? { key: 'files-copy-path', message: `Copied ${entry.path}` } : { key: 'files-copy-path', tone: 'error', message: 'Couldn’t copy the path.' })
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
