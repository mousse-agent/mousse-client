// Pictures a thread shows that live on its computer, after the desktop's thread-images.tsx and remote-reply-images.ts:
// a picture file a reply names by its path (`![Usage tab](/tmp/usage-tab.png)`), which the computer reads and hands
// over only for the reply that shows it (`thread.replyImage`), and an image of a message the thread sent by name and
// type only (`thread.messageImage`). Each is read once it is near the view, kept per picture (`pictureStore.ts`), and
// shows a box while it comes, the picture once read, or its name and why when it can't be shown.
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ComputerSession } from '../../connection/types'
import { REPLY_IMAGE_MAX_BYTES } from '../../connection/threadPictures'
import { Image as ImageIcon } from './icons'
import { MessageImage } from './ImageLightbox'
import { againPicture, againPictures, mayRetry, pictureFailureLine, usePicture, type PictureLoad } from './pictureStore'
import {
  ReplyImageMessage,
  ThreadPicturesContext,
  fileNameOf,
  isPictureDataUrl,
  localImagePath,
  messageImageKey,
  replyKey,
  type ThreadPictureSource,
} from './replyImageSources'
import './replyImages.css'

// ---- Where the pictures come from ----

/** Gives the transcript under it the pictures of `threadId` on the session's computer. */
export function ThreadPicturesProvider({ session, threadId, computerName, children }: { session: ComputerSession; threadId: string; computerName?: string; children: ReactNode }) {
  const prefix = `${session.nodeId}\n${threadId}\n`
  const source = useMemo<ThreadPictureSource>(
    () => ({
      prefix,
      computer: computerName?.trim() || 'the computer',
      ...(session.replyImage ? { replyImage: (messageId: string, src: string) => session.replyImage!(threadId, messageId, src) } : {}),
      ...(session.messageImage ? { messageImage: (messageId: string, index: number) => session.messageImage!(threadId, messageId, index) } : {}),
      ...(session.handedFile ? { handedFile: (messageId, file, sink, signal) => session.handedFile!(threadId, messageId, file, sink, signal) } : {}),
      ...(session.handedFileStates ? { handedFileStates: (messageId: string) => session.handedFileStates!(threadId, messageId) } : {}),
    }),
    [session, threadId, computerName, prefix],
  )
  // A session made again (after a reconnect) reads again the pictures of this thread that could not be shown.
  useEffect(() => againPictures(prefix), [session, prefix])
  return <ThreadPicturesContext.Provider value={source}>{children}</ThreadPicturesContext.Provider>
}

// ---- In view or close to it ----

/** How far outside the scrolled view a picture already counts as near: about two screens of chat. */
export const NEAR_VIEWPORT_MARGIN_PX = 1200

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent)
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return parent
  }
  return null
}

/**
 * Whether an element is in view or close to it, in the list that scrolls it: a picture far up a long chat is read only
 * once the chat is scrolled toward it. Once near, it stays so. Without `IntersectionObserver` everything is near.
 */
export function useNearViewport(element: HTMLElement | null): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (near || !element) return
    if (typeof IntersectionObserver === 'undefined') return setNear(true)
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true)
          observer.disconnect()
        }
      },
      { root: scrollerOf(element), rootMargin: `${NEAR_VIEWPORT_MARGIN_PX}px 0px` },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, near])
  return near
}

// ---- Drawing them ----

/** After this long a picture still being read says so in words (rulebook §9: over 2 s, say what is still loading). */
export const SLOW_PICTURE_MS = 2000

/**
 * A picture that can't be shown: its name, and why when that is known, in place of the picture (rulebook §9: the error
 * inline, with Retry when reading again may help).
 */
export function PictureNotShown({ label, title, why, onRetry }: { label: string; title?: string; why?: string; onRetry?: () => void }) {
  return (
    <span className="m-md-image-blocked" title={title ?? "This image can't be shown"}>
      <span className="m-md-image-name" role="img" aria-label={why ? `${label} (can't be shown: ${why})` : `${label} (can't be shown)`}>
        <ImageIcon size={14} aria-hidden />
        <span aria-hidden>{label}</span>
      </span>
      {why && (
        <span className="m-md-image-why" aria-hidden>
          {why}
        </span>
      )}
      {onRetry && (
        <button type="button" className="m-md-image-retry" aria-label={`Retry ${label}`} onClick={onRetry}>
          Retry
        </button>
      )}
    </span>
  )
}

/** An image in a reply's Markdown that lives on the computer (a file's path), or a `data:` picture. */
export function ReplyMarkdownImage({ src, alt, title }: { src: string; alt?: string; title?: string }) {
  const source = useContext(ThreadPicturesContext)
  const messageId = useContext(ReplyImageMessage)
  if (isPictureDataUrl(src)) return <MessageImage src={src.trim()} alt={alt} title={title} />
  const path = localImagePath(src)
  const label = alt?.trim() || (path ? fileNameOf(path) : 'Image')
  if (!path) return <PictureNotShown label={label} />
  if (!source?.replyImage || !messageId) return <PictureNotShown label={label} title={path} />
  return <RemoteReplyImage source={source} messageId={messageId} src={src} path={path} label={label} />
}

/** Why a picture can't be shown, and a Retry when reading again may help. */
function failure(image: PictureLoad, key: string, computer: string, maxBytes?: number): { why?: string; onRetry?: () => void } {
  if (image.step === 'ready') return { why: 'Not a picture' }
  if (image.step !== 'failed') return {}
  return { why: pictureFailureLine(image.reason, computer, maxBytes), ...(mayRetry(image.reason) ? { onRetry: () => againPicture(key) } : {}) }
}

function RemoteReplyImage({ source, messageId, src, path, label }: { source: ThreadPictureSource; messageId: string; src: string; path: string; label: string }) {
  const [box, setBox] = useState<HTMLElement | null>(null)
  const near = useNearViewport(box)
  const read = source.replyImage
  const key = replyKey(source, messageId, path)
  const image = usePicture(key, read && (() => read(messageId, src)), near)
  // Bytes that turned out not to draw say so in the same place.
  const [brokenUrl, setBrokenUrl] = useState<string>()
  if (image.step === 'ready' && brokenUrl !== image.url) {
    return <MessageImage src={image.url} alt={label} title={path} onError={() => setBrokenUrl(image.url)} />
  }
  if (image.step === 'ready' || image.step === 'failed') {
    return (
      <span className="m-md-picture is-failed">
        <PictureNotShown label={label} title={path} {...failure(image, key, source.computer, REPLY_IMAGE_MAX_BYTES)} />
      </span>
    )
  }
  return <PictureLoading boxRef={setBox} label={label} title={path} computer={source.computer} />
}

/**
 * The picture's place while it is read: a quiet box of its size (rulebook §9: no spinner outside buttons), which fades
 * in after a moment and, once reading takes long, says where the picture is coming from.
 */
function PictureLoading({ boxRef, label, title, computer, className = 'm-md-picture' }: { boxRef?: (element: HTMLElement | null) => void; label: string; title?: string; computer?: string; className?: string }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_PICTURE_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <span ref={boxRef} className={`${className} is-loading`} role="img" aria-busy="true" aria-label={`${label} (loading)`} title={title}>
      {slow && computer && (
        <span className="m-md-picture__slow" aria-hidden>
          Loading from {computer}
        </span>
      )}
    </span>
  )
}

/**
 * An image of a message (the person's own) that the thread sent without its bytes: read from the computer once near
 * the view, then shown and opened like the others. `onOpen` gets the picture's address.
 */
export function MessageAttachmentImage({ messageId, index, name, onOpen }: { messageId: string; index: number; name: string; onOpen: (src: string) => void }) {
  const source = useContext(ThreadPicturesContext)
  const [box, setBox] = useState<HTMLElement | null>(null)
  const near = useNearViewport(box)
  const read = source?.messageImage
  const key = source ? messageImageKey(source, messageId, index) : `none\n${messageId}\n${index}`
  const image: PictureLoad = usePicture(key, read && (() => read(messageId, index)), near)
  const [brokenUrl, setBrokenUrl] = useState<string>()
  if (image.step === 'ready' && brokenUrl !== image.url) {
    const url = image.url
    return (
      <button type="button" className="m-tl-user__image" aria-label={`Open ${name}`} onClick={() => onOpen(url)}>
        <img src={url} alt={name} onError={() => setBrokenUrl(url)} />
      </button>
    )
  }
  if (read && (image.step === 'idle' || image.step === 'loading' || image.step === 'waiting')) {
    return <PictureLoading boxRef={setBox} label={name} className="m-tl-user__image m-tl-user__image-state" />
  }
  return <PictureNotShown label={name} title={name} {...failure(image, key, source?.computer ?? 'the computer')} />
}
