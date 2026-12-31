// What a person sent with a message, inside its bubble: one row of equal tiles that scrolls sideways, the composer's
// row (AttachmentTile.tsx). A picture is its thumbnail, a video its frame with a play mark and its length, any other file
// its type icon, a short name and its size. A file this phone sent shows its poster, length and size from what the
// composer kept (`sentAttachments.ts`); any other shows by its name. A tap opens it: a picture in the viewer; a video or
// a file is read from the thread's attachment folder on its computer (`thread.attachedFile`), the video then playing in
// a full-screen viewer, the file opening the way a file a reply hands over does (`replyFiles.ts`). A file this phone
// sent, or read once, is kept on the phone (`mediaCache.ts`) and opens from there without reading it again.
import { useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode, type SyntheticEvent } from 'react'
import type { AttachedFileEntry } from '../../connection/attachedFilesMarker'
import { isThreadAttachmentPath } from '../../connection/attachedFiles'
import type { ChatImage, SentTile } from '../../connection/types'
import {
  fetchReplyFile,
  openReplyFile,
  replyFileFailureLine,
  shownAddress,
  stopReplyFile,
  useReplyFile,
  type ReplyFileFailure,
  type ReplyFileLoad,
} from '../lib/replyFiles'
import { showFileHere } from '../lib/openedFile'
import { sentFileMediaKey, useSentAttachment, type SentAttachment } from '../lib/sentAttachments'
import { useBackLayer } from '../state/backLayers'
import { Spinner } from '../components/primitives'
import { AttachmentTile, isVideoName } from '../components/AttachmentTile'
import { ImageLightbox } from './ImageLightbox'
import { MessageAttachmentImage } from './ReplyImages'
import { ThreadPicturesContext, imageDataUrl, isImageFile, type ThreadPictureSource } from './replyImageSources'
import { VideoViewer } from './VideoViewer'
import './sentFiles.css'

/** What a tile shows of a file besides its name. */
type Details = Partial<Pick<SentAttachment, 'poster' | 'durationMs' | 'size'>>

/** What this phone kept of a file it sent to the thread, found by the path it was kept at; until then, what it showed of it on the way (`tile`). */
function useKept(source: ThreadPictureSource | undefined, file: AttachedFileEntry, tile?: SentTile): Details | undefined {
  const kept = useSentAttachment(source?.sentScope, file.path)
  return kept ?? (tile && { poster: tile.src, durationMs: tile.durationMs, size: tile.size })
}

/** The tiles of one kind this phone showed on the way, when they are the message's `files` of that kind, one for one. */
function tilesFor(sent: readonly SentTile[] | undefined, kind: SentTile['kind'], files: readonly AttachedFileEntry[]): readonly SentTile[] {
  const tiles = sent?.filter((tile) => tile.kind === kind) ?? []
  return tiles.length === files.length ? tiles : []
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

/** How tall a picture sent alone is, and how many times its own size at most, so a tiny one is not a blur. */
const ALONE_HEIGHT = 200
const MOST_ENLARGED = 2

/**
 * The row of what was sent with a message. Over its bubble (`m-tl-user__message`) the tiles share the message's width,
 * and four or more scroll sideways with the next one cut (sentFiles.css); a `picture` alone keeps its own shape.
 */
export function SentTiles({ count, picture, children }: { count: number; picture: boolean; children: ReactNode }) {
  const [small, setSmall] = useState<CSSProperties>()
  const alone = picture && count === 1
  const measure = ({ target }: SyntheticEvent) => {
    if (!(target instanceof HTMLImageElement)) return
    const height = target.naturalHeight * MOST_ENLARGED
    if (height && height < ALONE_HEIGHT) setSmall({ height, maxWidth: target.naturalWidth * MOST_ENLARGED })
  }
  return (
    <div className="m-tile-row m-tl-user__tiles" data-tiles={alone ? 'picture' : count > 3 ? 'many' : count} style={alone ? small : undefined} role="region" aria-label={count === 1 ? 'Attachment' : 'Attachments'} onLoadCapture={alone ? measure : undefined}>
      {children}
    </div>
  )
}

/**
 * A message's pictures, videos and other files, in that order, as one row of tiles; why a file did not open under it.
 * `queued`: `messageId` is a message the thread does not have yet, which its computer keeps in the queue. `sent`: the
 * tiles this phone showed while it sent it (`QueueRow.sent`).
 */
export function SentAttachments({ messageId, queued = false, images, files, sent }: { messageId: string; queued?: boolean; images: readonly ChatImage[]; files: readonly AttachedFileEntry[]; sent?: readonly SentTile[] }) {
  const source = useContext(ThreadPicturesContext)
  const [viewing, setViewing] = useState<{ src: string; name: string }>()
  const [playing, setPlaying] = useState<{ file: AttachedFileEntry; path: string }>()
  const [problem, setProblem] = useState<Problem>()
  const videos = files.filter((file) => isVideoName(file.name))
  const others = files.filter((file) => !isVideoName(file.name))
  const videoTiles = tilesFor(sent, 'video', videos)
  const otherTiles = tilesFor(sent, 'file', others)
  const count = images.length + files.length
  if (!count) return null
  return (
    <>
      <SentTiles count={count} picture={images.length === 1}>
        {images.map((image, index) => {
          const src = imageDataUrl(image)
          return src ? (
            <AttachmentTile key={`i${index}`} kind="picture" name={image.name} src={src} onOpen={() => setViewing({ src, name: image.name })} />
          ) : (
            // Sent by name and type only (an older image of a long thread): read from the computer (ReplyImages.tsx).
            <MessageAttachmentImage key={`i${index}`} messageId={messageId} queued={queued} index={index} name={image.name} onOpen={(read) => setViewing({ src: read, name: image.name })} />
          )
        })}
        {videos.map((file, index) => {
          const path = readablePath(source, file)
          return <SentVideoTile key={`v${index}`} source={source} file={file} tile={videoTiles[index]} path={path} onPlay={path && source ? () => setPlaying({ file, path }) : undefined} />
        })}
        {others.map((file, index) => (
          <SentFileTile key={`f${index}`} source={source} file={file} tile={otherTiles[index]} onView={(src) => setViewing({ src, name: file.name })} onProblem={setProblem} />
        ))}
      </SentTiles>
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

function SentVideoTile({ source, file, tile, path, onPlay }: { source: ThreadPictureSource | undefined; file: AttachedFileEntry; tile?: SentTile; path?: string; onPlay?: () => void }) {
  const kept = useKept(source, file, tile)
  const load = useReplyFile(keyOf(source, path ?? file.name))
  const [posterFailed, setPosterFailed] = useState(false)
  const poster = kept?.poster && !posterFailed ? kept.poster : undefined
  return (
    <span className="m-tl-tile-slot" onErrorCapture={() => setPosterFailed(true)}>
      <AttachmentTile kind="video" name={file.name} src={poster} durationMs={kept?.durationMs} onOpen={onPlay} busy={load.step === 'reading'} />
    </span>
  )
}

function SentFileTile({ source, file, tile, onView, onProblem }: { source: ThreadPictureSource | undefined; file: AttachedFileEntry; tile?: SentTile; onView: (src: string) => void; onProblem: (problem: Problem | undefined) => void }) {
  const path = readablePath(source, file)
  const key = keyOf(source, path ?? file.name)
  const load = useReplyFile(key)
  const kept = useKept(source, file, tile)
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
    if (showFileHere(file.name, ready)) return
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
 * then played with the system's controls (`VideoViewer`). Back or Close stops reading it.
 */
function SentVideoViewer({ source, file, path, onClose }: { source: ThreadPictureSource; file: AttachedFileEntry; path: string; onClose: () => void }) {
  const key = keyOf(source, path)
  const load = useReplyFile(key)
  const kept = useKept(source, file)
  return (
    <VideoViewer
      name={file.name}
      load={load}
      from={source.computer}
      start={() => void fetchSent(source, key, path, file.name, kept?.size ?? 0)}
      stop={() => stopReplyFile(key)}
      failureLine={(reason) => sentFileFailureLine(reason, source.computer)}
      onClose={onClose}
    />
  )
}
