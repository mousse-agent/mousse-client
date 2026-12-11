// What a person sent with a message, inside its bubble: one row of equal tiles that scrolls sideways, the composer's
// row (AttachmentTile.tsx). A picture is its thumbnail, a video its frame with a play mark and its length, any other file
// its type icon, a short name and its size. A file this phone sent shows its poster, length and size from what the
// composer kept (`sentAttachments.ts`); any other shows by its name. A tap opens it: a picture in the viewer; a video or
// a file is read from the thread's attachment folder on its computer (`thread.attachedFile`), the video then playing in
// a full-screen viewer, the file opening the way a file a reply hands over does (`replyFiles.ts`). A file this phone
// sent, or read once, is kept on the phone (`mediaCache.ts`) and opens from there without reading it again.
import { useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AttachedFileEntry } from '../../connection/attachedFilesMarker'
import { isThreadAttachmentPath } from '../../connection/attachedFiles'
import type { ChatImage } from '../../connection/types'
import {
  fetchReplyFile,
  mayFetchAgain,
  openReplyFile,
  replyFileFailureLine,
  shownAddress,
  stopReplyFile,
  useReplyFile,
  type ReplyFileFailure,
  type ReplyFileLoad,
} from '../lib/replyFiles'
import { sentFileMediaKey, useSentAttachment, type SentAttachment } from '../lib/sentAttachments'
import { useBackLayer } from '../state/backLayers'
import { Spinner } from '../components/primitives'
import { AttachmentTile, isVideoName } from '../components/AttachmentTile'
import { ImageLightbox } from './ImageLightbox'
import { MessageAttachmentImage } from './ReplyImages'
import { ThreadPicturesContext, isImageFile, type ThreadPictureSource } from './replyImageSources'
import { X } from './icons'
import './sentFiles.css'

/** What this phone kept of a file it sent to the thread, if it sent this one this run: found by the path it was kept at. */
function useKept(source: ThreadPictureSource | undefined, file: AttachedFileEntry): SentAttachment | undefined {
  return useSentAttachment(source?.sentScope, file.path)
}

/** The file's path when the phone can read it: one in the thread's attachment folder, from a computer that hands such files over. */
function readablePath(source: ThreadPictureSource | undefined, file: AttachedFileEntry): string | undefined {
  return source?.attachedFile && source.threadId && file.path && isThreadAttachmentPath(source.threadId, file.path) ? file.path : undefined
}

const keyOf = (source: ThreadPictureSource | undefined, path: string) => `${source?.prefix ?? 'none\n'}attached\n${path}`

/** What a file that could not be read says. An older computer refuses the read itself. */
export function sentFileFailureLine(reason: ReplyFileFailure, computer: string): string {
  return reason === 'update' ? 'Update Mousse on this computer to open this file from the phone.' : replyFileFailureLine(reason, computer)
}

/**
 * Reads the file at `path` into the phone, keeping its progress (`fetchReplyFile`). A copy kept on this phone (sent from
 * it, or read once before) opens from there instead, unless its size changed (`mediaCache.ts`).
 */
function fetchSent(source: ThreadPictureSource, key: string, path: string, name: string, size: number): Promise<ReplyFileLoad> {
  const read = source.attachedFile!
  const cache = source.sentScope ? { key: sentFileMediaKey(source.sentScope, path), ...(size > 0 ? { size } : {}) } : undefined
  return fetchReplyFile(key, { name, size }, (sink, signal) => read(path, sink, signal), cache)
}

/** Why a file that was tapped did not open, shown under the row. */
type Problem = { name: string; why: string }

/** A message's pictures, videos and other files, in that order, as one row of tiles; why a file did not open under it. */
export function SentAttachments({ messageId, images, files }: { messageId: string; images: readonly ChatImage[]; files: readonly AttachedFileEntry[] }) {
  const source = useContext(ThreadPicturesContext)
  const [viewing, setViewing] = useState<{ src: string; name: string }>()
  const [playing, setPlaying] = useState<{ file: AttachedFileEntry; path: string }>()
  const [problem, setProblem] = useState<Problem>()
  const videos = files.filter((file) => isVideoName(file.name))
  const others = files.filter((file) => !isVideoName(file.name))
  const count = images.length + files.length
  if (!count) return null
  return (
    <>
      <div className="m-tile-row m-tl-user__tiles" role="region" aria-label={count === 1 ? 'Attachment' : 'Attachments'}>
        {images.map((image, index) => {
          const src = image.data ? `data:${image.mimeType};base64,${image.data}` : undefined
          return src ? (
            <AttachmentTile key={`i${index}`} kind="picture" name={image.name} src={src} onOpen={() => setViewing({ src, name: image.name })} />
          ) : (
            // Sent by name and type only (an older image of a long thread): read from the computer (ReplyImages.tsx).
            <MessageAttachmentImage key={`i${index}`} messageId={messageId} index={index} name={image.name} onOpen={(read) => setViewing({ src: read, name: image.name })} />
          )
        })}
        {videos.map((file, index) => {
          const path = readablePath(source, file)
          return <SentVideoTile key={`v${index}`} source={source} file={file} path={path} onPlay={path && source ? () => setPlaying({ file, path }) : undefined} />
        })}
        {others.map((file, index) => (
          <SentFileTile key={`f${index}`} source={source} file={file} onView={(src) => setViewing({ src, name: file.name })} onProblem={setProblem} />
        ))}
      </div>
      {problem && (
        <p className="m-tl-sent__problem" role="alert">
          {problem.name}: {problem.why}
        </p>
      )}
      {viewing && <ImageLightbox src={viewing.src} name={viewing.name} onClose={() => setViewing(undefined)} />}
      {playing && source && <SentVideoViewer source={source} file={playing.file} path={playing.path} onClose={() => setPlaying(undefined)} />}
    </>
  )
}

function SentVideoTile({ source, file, path, onPlay }: { source: ThreadPictureSource | undefined; file: AttachedFileEntry; path?: string; onPlay?: () => void }) {
  const kept = useKept(source, file)
  const load = useReplyFile(keyOf(source, path ?? file.name))
  const [posterFailed, setPosterFailed] = useState(false)
  const poster = kept?.poster && !posterFailed ? kept.poster : undefined
  return (
    <span className="m-tl-tile-slot" onErrorCapture={() => setPosterFailed(true)}>
      <AttachmentTile kind="video" name={file.name} src={poster} durationMs={kept?.durationMs} onOpen={onPlay} busy={load.step === 'reading'} />
    </span>
  )
}

function SentFileTile({ source, file, onView, onProblem }: { source: ThreadPictureSource | undefined; file: AttachedFileEntry; onView: (src: string) => void; onProblem: (problem: Problem | undefined) => void }) {
  const path = readablePath(source, file)
  const key = keyOf(source, path ?? file.name)
  const load = useReplyFile(key)
  const kept = useKept(source, file)
  const live = useRef(true)
  useEffect(
    () => () => {
      live.current = false
    },
    [],
  )

  async function open(ready: Extract<ReplyFileLoad, { step: 'ready' }>) {
    const picture = isImageFile(file.name) && ready.mimeType.startsWith('image/') ? shownAddress(ready) : undefined
    if (picture) return onView(picture)
    try {
      await openReplyFile(file.name, ready)
    } catch (error) {
      if (live.current) onProblem({ name: file.name, why: error instanceof Error && error.message ? error.message : 'This file couldn’t be opened on this phone.' })
    }
  }

  async function act() {
    if (!path || !source) return
    if (load.step === 'reading') return stopReplyFile(key)
    onProblem(undefined)
    if (load.step === 'ready') return open(load)
    const end = await fetchSent(source, key, path, file.name, kept?.size ?? 0)
    if (!live.current) return
    if (end.step === 'ready') await open(end)
    else if (end.step === 'failed' && end.reason !== 'cancelled') onProblem({ name: file.name, why: sentFileFailureLine(end.reason, source.computer) })
  }

  return <AttachmentTile kind="file" name={file.name} size={kept?.size} onOpen={path && source ? () => void act() : undefined} busy={load.step === 'reading'} />
}

/**
 * A sent video full screen: read whole from the computer first (a sent video is at most 18 MB), with how far it came,
 * then played with the system's controls. Back or Close stops reading it.
 */
function SentVideoViewer({ source, file, path, onClose }: { source: ThreadPictureSource; file: AttachedFileEntry; path: string; onClose: () => void }) {
  const key = keyOf(source, path)
  const load = useReplyFile(key)
  const kept = useKept(source, file)
  const [unplayable, setUnplayable] = useState(false)
  const close = useRef<HTMLButtonElement>(null)
  const latest = useRef({ key, load })
  latest.current = { key, load }
  const shut = () => {
    if (latest.current.load.step === 'reading') stopReplyFile(latest.current.key)
    onClose()
  }
  useBackLayer(true, shut)
  const start = () => {
    setUnplayable(false)
    void fetchSent(source, key, path, file.name, kept?.size ?? 0)
  }
  // A file already read plays at once, and one that failed waits for Try again. Opened again while the read it stopped
  // is still ending, it starts a new read once that one is cancelled.
  const cancelled = load.step === 'failed' && load.reason === 'cancelled'
  useEffect(() => {
    if (load.step === 'idle' || cancelled) start()
  }, [load.step, cancelled])
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    close.current?.focus()
    return () => opener?.focus()
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') shut()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const src = load.step === 'ready' ? shownAddress(load) : undefined
  let body
  if (src && !unplayable) {
    body = <video className="m-tl-video__player" src={src} controls autoPlay playsInline aria-label={file.name} onError={() => setUnplayable(true)} />
  } else if (load.step === 'failed' && load.reason !== 'cancelled') {
    body = (
      <div className="m-tl-video__state">
        <p role="alert">{sentFileFailureLine(load.reason, source.computer)}</p>
        {mayFetchAgain(load.reason) && (
          <button type="button" className="m-tl-video__retry" onClick={start}>
            Try again
          </button>
        )}
      </div>
    )
  } else if (unplayable || (load.step === 'ready' && !src)) {
    body = (
      <div className="m-tl-video__state">
        <p role="alert">This video can’t be played on this phone.</p>
      </div>
    )
  } else {
    const percent = load.step === 'reading' && load.size > 0 ? Math.min(100, Math.floor((load.received / load.size) * 100)) : 0
    body = (
      <div className="m-tl-video__state">
        <Spinner size={28} />
        <p role="status">Getting the video from {source.computer}… {percent}%</p>
        <span className="m-tl-video__bar" role="progressbar" aria-label={`Getting ${file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <span style={{ width: `${percent}%` }} />
        </span>
      </div>
    )
  }
  return createPortal(
    <div className="m-tl-lightbox m-tl-video" role="dialog" aria-modal="true" aria-label={file.name}>
      {body}
      <button ref={close} type="button" className="m-tl-lightbox__close" aria-label="Close video" onClick={shut}>
        <X size={20} />
      </button>
    </div>,
    document.body,
  )
}
