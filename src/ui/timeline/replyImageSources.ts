// Where a thread's pictures come from (ReplyImages.tsx draws them): which image sources are pictures of the thread's
// computer, the thread and reply they belong to, and the thread's gallery with those pictures once read.
import { createContext, useContext, useMemo } from 'react'
import type { AppletId } from '../../connection/appletStates'
import type { AppletSubmission, ChatImage } from '../../connection/types'
import type { PictureSizes } from '../../connection/pictureSizes'
import type { ThreadPicture } from '../../connection/threadPictures'
import type { HandedFilePiece, HandedFileRef, HandedFileState } from '../../connection/handedFiles'
import type { GalleryImage } from './ImageLightbox'
import type { AppletPlace } from '../applets/appletStates'
import { keepPicture, pictureUrl, subscribePictures } from './pictureStore'

// ---- Which sources are pictures of the computer ----

/** The file types a reply's picture may have, by name. */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])
const DRIVE = /^[A-Za-z]:[\\/]/

/** True when a file name or path ends in a type a chat shows as a picture. */
export function isImageFile(name: string): boolean {
  const extension = /\.([a-z0-9]+)$/i.exec(name.trim())?.[1]?.toLowerCase()
  return extension !== undefined && IMAGE_EXTENSIONS.has(extension)
}

const decoded = (value: string): string | null => {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/**
 * The picture file an image's `src` names: a full local path or a `file:` URL of one, ending in a picture type. Null
 * for anything else: relative paths, network shares, other schemes and other file types. The desktop's
 * shared/replyImages.ts `localImagePath`, which the computer applies too.
 */
export function localImagePath(src: string): string | null {
  const value = src.trim()
  let path: string | null = value
  if (/^file:/i.test(value)) {
    let url: URL
    try {
      url = new URL(value)
    } catch {
      return null
    }
    if (url.host && url.host !== 'localhost') return null
    path = decoded(url.pathname)
    // file:///C:/photo.png names C:/photo.png.
    if (path && /^\/[a-zA-Z]:[\\/]/.test(path)) path = path.slice(1)
  } else {
    // Markdown escapes a path's spaces and other characters (%20).
    path = decoded(value)
  }
  if (!path || path.includes('\0') || /^[\\/]{2}/.test(path)) return null
  if (!DRIVE.test(path) && !path.startsWith('/')) return null
  return isImageFile(path) ? path : null
}

/** A `data:` picture of a type a chat shows (never SVG), which shows as it is. */
export function isPictureDataUrl(src: string): boolean {
  return /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(src.trim())
}

/** True for an image `src` this file draws: a picture file of the computer, or a `data:` picture. */
export function isThreadPictureSource(src: string): boolean {
  return isPictureDataUrl(src) || localImagePath(src) !== null
}

export const fileNameOf = (path: string) => path.split(/[\\/]/).pop() || path

// ---- Where the pictures come from ----

/** The thread a transcript shows, and how its computer's pictures are read. */
export interface ThreadPictureSource {
  /** Starts every key of this thread's pictures. */
  prefix: string
  computer: string
  replyImage?: (messageId: string, src: string) => Promise<ThreadPicture>
  /** `queued`: the message was still in the queue when its picture was drawn. */
  messageImage?: (messageId: string, index: number, queued?: boolean) => Promise<ThreadPicture>
  /** Reads a file a reply hands over, piece by piece (`thread.handedFile`). */
  handedFile?: (
    messageId: string,
    file: Pick<HandedFileRef, 'id' | 'size'>,
    sink: (piece: HandedFilePiece) => Promise<void> | void,
    signal?: AbortSignal,
  ) => Promise<{ size: number; mimeType: string }>
  /** Reads an applet a reader is given as an attachment. */
  readerApplet?: (messageId: string, fileId: string) => Promise<AppletSubmission>
  /** Where what is done in an applet of this thread is kept. */
  appletPlace?: (applet: AppletId) => AppletPlace
  /** What each file a reply hands is now (`thread.handedFileStates`). */
  handedFileStates?: (messageId: string) => Promise<Map<string, HandedFileState>>
  /** The thread's id on its computer: a sent file opens only from its attachment folder (`isThreadAttachmentPath`). */
  threadId?: string
  /** `<nodeId>.<threadId>`: what this phone keeps the files it sent to the thread under (`sentAttachments.ts`). */
  sentScope?: string
  /** Reads a file sent with a message, whole, piece by piece, from the thread's attachment folder (`thread.attachedFile`). */
  attachedFile?: (
    path: string,
    sink: (piece: HandedFilePiece) => Promise<void> | void,
    signal?: AbortSignal,
  ) => Promise<{ size: number; mimeType: string }>
}

export const ThreadPicturesContext = createContext<ThreadPictureSource | undefined>(undefined)
/** The reply a text belongs to: the computer hands over a picture by the reply that shows it. */
export const ReplyImageMessage = createContext<string | undefined>(undefined)
/** The sizes of that reply's pictures, by path, and whether it is still being written. */
export const ReplyPictures = createContext<{ sizes?: PictureSizes; writing?: boolean }>({})

export const replyKey = (source: ThreadPictureSource, messageId: string, path: string) => `${source.prefix}reply\n${messageId}\n${path}`
/** The same for a message in the queue and once the thread has it: a steer's copy keeps the queued message's id. */
export const messageImageKey = (source: Pick<ThreadPictureSource, 'prefix'>, messageId: string, index: number) => `${source.prefix}image\n${messageId}\n${index}`
export const picturesPrefix = (nodeId: string, threadId: string) => `${nodeId}\n${threadId}\n`

/** An image's address when the phone has its bytes. */
export const imageDataUrl = ({ mimeType, data }: ChatImage) => (data ? `data:${mimeType};base64,${data}` : undefined)

/** Keeps the pictures this phone sent with a message, by the id the computer gave it (`keepPicture`). */
export function keepSentPictures(nodeId: string, threadId: string, messageId: string, images: readonly ChatImage[] = []): void {
  images.forEach((image, index) => {
    const url = imageDataUrl(image)
    if (url) keepPicture(messageImageKey({ prefix: picturesPrefix(nodeId, threadId) }, messageId, index), url)
  })
}

// ---- The thread's gallery ----

/** The address a gallery entry opens as: a computer's picture once read, a `data:` picture as it is; else none. */
function galleryAddress(source: ThreadPictureSource | undefined, src: string): string | undefined {
  if (isPictureDataUrl(src)) return src.trim()
  const path = localImagePath(src)
  if (!path) return src
  if (!source) return undefined
  return findReadPicture(`${source.prefix}reply\n`, `\n${path}`)
}

/** The address of a read picture whose key starts with `start` and ends with `end`. */
function findReadPicture(start: string, end: string): string | undefined {
  for (const key of readKeys) if (key.startsWith(start) && key.endsWith(end)) return pictureUrl(key)
  return undefined
}

/** Keys of pictures read so far, kept in step with the store for the gallery's lookup. */
const readKeys = new Set<string>()
subscribePictures((key, state) => {
  if (state.step === 'ready') readKeys.add(key)
  else readKeys.delete(key)
})

/**
 * The thread's gallery as the viewer steps through it: a picture of the computer's (named by its path) opens as the
 * picture once read, and is left out when it was not read by the time the viewer opened (so the place of the picture
 * on screen never shifts under the person while a picture nearby comes in).
 */
export function useResolvedGallery(gallery: readonly GalleryImage[]): readonly GalleryImage[] {
  const source = useContext(ThreadPicturesContext)
  return useMemo(() => {
    if (!gallery.some((image) => isThreadPictureSource(image.src))) return gallery
    return gallery.flatMap((image) => {
      const src = galleryAddress(source, image.src)
      return src ? [{ ...image, src }] : []
    })
  }, [gallery, source])
}

/** The `src` a reply's image keeps in the thread's gallery: a computer's picture by its path, a `data:` picture. */
export function galleryPictureSource(src: string): string | undefined {
  return isThreadPictureSource(src) ? src.trim() : undefined
}
