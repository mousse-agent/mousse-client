// The attached file open in the app (lib/openedFile.ts), full screen over the thread or bot chat it came with: Markdown
// rendered, text and code as the Files panel shows them, an SVG drawn, a PDF's pages, a sound's player; a picture in the
// image viewer and a video in the video viewer. Its title bar hands the file to another app or shares it. Back closes it.
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Capacitor } from '@capacitor/core'
import { closeOpenedFile, useOpenedFile, type OpenedFile, type ReadyFile } from '../lib/openedFile'
import { useFileViewPrefs } from '../lib/fileViewPrefs'
import { pauseOtherMedia } from '../lib/playOne'
import { pictureActions } from '../lib/pictureActions'
import { fileSizeText, openReplyFile, shareReplyFile, shownAddress } from '../lib/replyFiles'
import { Picture, TextLines, useBlobUrl, ViewPills } from '../screens/FilesPanel'
import { useBackLayer } from '../state/backLayers'
import { useRouter } from '../state/router'
import { ImageLightbox } from '../timeline/ImageLightbox'
import { openLink, safeHref } from '../timeline/actions'
import { Markdown, MarkdownImageRenderer } from '../timeline/Markdown'
import { VideoViewer } from '../timeline/VideoViewer'
import { showToast } from '../toast/toastStore'
import { useToastFloor } from '../toast/ToastHost'
import { ArrowLeft, Download, ExternalLink, FileText, Share } from './icons'
import { Button, IconButton, Spinner, TopBar } from './primitives'
import './fileViewer.css'

const PdfPages = lazy(() => import('./PdfPages'))

const failed = (error: unknown) => showToast({ key: 'file-viewer', tone: 'error', message: error instanceof Error && error.message ? error.message : 'This file couldn’t be opened on this phone.' })
const share = (name: string, file: ReadyFile) => void shareReplyFile(name, file).catch(failed)
/** The phone's apps take only a file it keeps: one that still waits in a message box is just shown (lib/openDraftFile.ts). */
const mayLeave = (file: ReadyFile) => !Capacitor.isNativePlatform() || !!file.uri
/** Only Android opens a file in an app the person picks; elsewhere sharing is the way out. */
const elsewhere = (name: string, file: ReadyFile) =>
  Capacitor.getPlatform() === 'android' && mayLeave(file) ? () => void openReplyFile(name, file).catch(failed) : undefined

/** Shows the opened file, over whichever screen is up; going to another screen closes it. */
export function FileViewerHost() {
  const opened = useOpenedFile()
  const { route } = useRouter()
  useEffect(() => closeOpenedFile, [route])
  if (!opened) return null
  const { name, file, kind, channel } = opened
  const src = shownAddress(file)
  if (kind === 'image') return <ImageLightbox src={src} name={name} onClose={closeOpenedFile} {...(channel === undefined ? {} : { actions: pictureActions(async () => ({ name, file })) })} />
  if (kind === 'video') return <VideoViewer src={src} name={name} from="" failureLine={() => ''} onElsewhere={elsewhere(name, file)} onClose={closeOpenedFile} />
  return <FileViewer key={src} opened={opened} />
}

/** The file's bytes, read from where the phone keeps it. */
function useBytes(src: string | undefined): { bytes?: Uint8Array; failed?: boolean } {
  const [read, setRead] = useState<{ bytes?: Uint8Array; failed?: boolean }>({})
  useEffect(() => {
    let live = true
    fetch(src ?? '')
      .then(async (response) => {
        if (!response.ok) throw new Error(`${response.status}`)
        return new Uint8Array(await response.arrayBuffer())
      })
      .then((bytes) => { if (live) setRead({ bytes }) }, () => { if (live) setRead({ failed: true }) })
    return () => { live = false }
  }, [src])
  return read
}

/** A picture named in a file from somebody else: a link, as loading it would tell its server who reads the file. */
function linked({ src, alt }: { src: string; alt?: string }) {
  const href = safeHref(src), words = alt?.trim()
  return href ? <a href={href} onClick={(event) => { event.preventDefault(); openLink(href) }}>{words || href}</a> : <>{words}</>
}

function FileViewer({ opened: { name, file, kind, channel } }: { opened: OpenedFile }) {
  const src = shownAddress(file)
  const [unshown, setUnshown] = useState(false)
  const [prefs, setPrefs] = useFileViewPrefs(name)
  const onTop = useBackLayer(true, closeOpenedFile)
  const root = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  useToastFloor(bar)
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    root.current?.focus()
    return () => opener?.focus()
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && onTop()) closeOpenedFile() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const openElsewhere = elsewhere(name, file)
  const texts = kind === 'markdown' || kind === 'svg' || kind === 'text'
  const cannot = () => setUnshown(true)
  return createPortal(
    <div ref={root} className="m-file-viewer m-files" role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}>
      <TopBar
        leading={<IconButton label="Back" onClick={closeOpenedFile}><ArrowLeft size={22} /></IconButton>}
        title={name}
        subtitle={fileSizeText(file.size)}
        trailing={
          <>
            {openElsewhere && <IconButton label="Open in another app" onClick={openElsewhere}><ExternalLink size={20} /></IconButton>}
            {mayLeave(file) && (Capacitor.isNativePlatform()
              ? <IconButton label="Share" onClick={() => share(name, file)}><Share size={20} /></IconButton>
              : <IconButton label="Download" onClick={() => share(name, file)}><Download size={20} /></IconButton>)}
          </>
        }
      />
      <div className="m-files__body m-files__body--file" data-bar={texts && !unshown ? '' : undefined}>
        {unshown ? (
          <div className="m-files__state" role="alert">
            <FileText size={28} aria-hidden="true" />
            <p>Mousse can’t show this file.</p>
            {openElsewhere && <Button variant="ghost" onClick={openElsewhere}>Open in another app</Button>}
          </div>
        ) : kind === 'audio' ? (
          <div className="m-files__state">
            <audio className="m-file-viewer__audio" src={src} controls autoPlay aria-label={name} onPlay={(event) => pauseOtherMedia(event.currentTarget)} onError={cannot} />
          </div>
        ) : (
          <MarkdownImageRenderer.Provider value={channel === undefined ? undefined : linked}>
            <ReadBody name={name} src={src} kind={kind} prefs={prefs} onUnshown={cannot} />
          </MarkdownImageRenderer.Provider>
        )}
      </div>
      {texts && !unshown && (
        <div ref={bar} className="m-files-bar-wrap">
          <div className="m-files-bar" role="toolbar" aria-label={`${name} options`}>
            <div className="m-files-bar__pills"><ViewPills kind={kind} prefs={prefs} onChange={setPrefs} /></div>
          </div>
        </div>
      )}
    </div>,
    document.body,
  )
}

/** A file drawn from its bytes: a PDF's pages, or text in the way chosen in the bottom bar. */
function ReadBody({ name, src, kind, prefs, onUnshown }: {
  name: string
  src: string | undefined
  kind: OpenedFile['kind']
  prefs: ReturnType<typeof useFileViewPrefs>[0]
  onUnshown(): void
}) {
  const { bytes, failed } = useBytes(src)
  const [text, setText] = useState<string>()
  const drawn = useBlobUrl(kind === 'svg' ? text : undefined, 'image/svg+xml')
  useEffect(() => {
    if (failed) return onUnshown()
    if (!bytes || kind === 'pdf') return
    const decoded = new TextDecoder().decode(bytes)
    // Its name said text; its content is not.
    if (decoded.includes('\0')) onUnshown()
    else setText(decoded)
  }, [bytes, failed, kind])
  const wait = <div className="m-loading m-loading--late"><Spinner label="Opening file" /></div>
  if (kind === 'pdf') return bytes ? <Suspense fallback={wait}><PdfPages name={name} bytes={bytes} onFailed={onUnshown} /></Suspense> : wait
  if (text === undefined) return wait
  if (kind === 'svg' && prefs.mode === 'shown') return <Picture url={drawn} name={name} onError={onUnshown} />
  if (kind === 'markdown' && prefs.mode === 'shown') {
    return <div className="m-files__md" data-wrap={prefs.wrap || undefined} role="region" aria-label={name} tabIndex={0}><Markdown text={text} /></div>
  }
  return <TextLines content={text} name={name} wrap={prefs.wrap} numbers={prefs.numbers} />
}
