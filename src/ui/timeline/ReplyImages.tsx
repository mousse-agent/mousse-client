// Pictures a thread shows that live on its computer, after the desktop's thread-images.tsx and remote-reply-images.ts:
// a picture file a reply names by its path (`![Usage tab](/tmp/usage-tab.png)`), which the computer reads and hands
// over only for the reply that shows it (`thread.replyImage`), and an image of a message the thread sent by name and
// type only (`thread.messageImage`). Each is read once it is near the view, kept per picture (`pictureStore.ts`), and
// shows a box while it comes, the picture once read, or its name and why when it can't be shown.
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AppletId, ThreadAppletStates } from '../../connection/appletStates'
import type { ComputerSession } from '../../connection/types'
import { REPLY_IMAGE_MAX_BYTES, type ThreadPicture } from '../../connection/threadPictures'
import { safeHref } from './actions'
import { Image as ImageIcon } from './icons'
import { ImageLightbox } from './ImageLightbox'
import { IN_LINE_HEIGHT, LIKELY_IN_LINE, useShownFrame, type PictureSize } from './pictureFrame'
import { AttachmentTile } from '../components/AttachmentTile'
import { againPicture, againPictures, mayRetry, pictureFailure, pictureFailureLine, usePicture, type PictureLoad } from './pictureStore'
import {
  ReplyImageMessage,
  ThreadPicturesContext,
  fileNameOf,
  isPictureDataUrl,
  isThreadPictureSource,
  localImagePath,
  messageImageKey,
  picturesPrefix,
  replyKey,
  type ThreadPictureSource,
} from './replyImageSources'
import './replyImages.css'

// ---- Where the pictures come from ----

/**
 * Reads an image of a message. One still in the queue when it was drawn is read from there, or from the thread, which has
 * it under the same id once a reply has read it.
 */
async function readMessagePicture(session: ComputerSession, threadId: string, messageId: string, index: number, queued: boolean): Promise<ThreadPicture> {
  if (queued && session.queuedImage) {
    try {
      return await session.queuedImage(threadId, messageId, index)
    } catch (error) {
      if (!session.messageImage || pictureFailure(error) !== 'missing') throw error
    }
  }
  return session.messageImage!(threadId, messageId, index)
}

/** Gives the transcript, or the queue, under it the pictures of `threadId` on the session's computer. */
export function ThreadPicturesProvider({ session, threadId, computerName, applets, children }: {
  session: ComputerSession
  threadId: string
  computerName?: string
  /** The store's, which outlives the session (`ComputerStore.applets`). */
  applets?: ThreadAppletStates
  children: ReactNode
}) {
  const prefix = picturesPrefix(session.nodeId, threadId)
  const source = useMemo<ThreadPictureSource>(
    () => ({
      prefix,
      computer: computerName?.trim() || 'the computer',
      ...(session.replyImage ? { replyImage: (messageId: string, src: string) => session.replyImage!(threadId, messageId, src) } : {}),
      ...(session.messageImage || session.queuedImage ? { messageImage: (messageId: string, index: number, queued = false) => readMessagePicture(session, threadId, messageId, index, queued) } : {}),
      ...(session.handedFile ? { handedFile: (messageId, file, sink, signal) => session.handedFile!(threadId, messageId, file, sink, signal) } : {}),
      ...(session.readerApplet ? { readerApplet: (messageId: string, fileId: string) => session.readerApplet!(threadId, messageId, fileId) } : {}),
      ...(session.handedFileStates ? { handedFileStates: (messageId: string) => session.handedFileStates!(threadId, messageId) } : {}),
      ...(applets ? {
        appletPlace: (applet: AppletId) => ({
          key: `${prefix}${applet.appletId}/${applet.revisionId}`,
          link: session,
          read: () => applets.appletState(threadId, applet),
          save: (state: unknown) => applets.saveAppletState(threadId, applet, state),
        }),
      } : {}),
      threadId,
      sentScope: `${session.nodeId}.${threadId}`,
      ...(session.attachedFile ? { attachedFile: (path, sink, signal) => session.attachedFile!(threadId, path, sink, signal) } : {}),
    }),
    [session, threadId, computerName, prefix, applets],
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

type Frame = ReturnType<typeof useShownFrame>

/** A picture in its box (`useShownFrame`): a tap opens it large. */
function ShownPicture({ frame, src, alt, title, onError }: { frame: Frame; src: string; alt?: string; title?: string; onError: () => void }) {
  const [open, setOpen] = useState(false)
  const label = alt?.trim() || undefined
  return (
    <>
      <span className={frame.className} style={frame.style}>
        <button type="button" className="m-md-image" aria-label={label ? `Open image: ${label}` : 'Open image'} onClick={() => setOpen(true)}>
          <img className="m-md-img" src={src} alt={alt ?? ''} title={title} loading="lazy" decoding="async" onLoad={frame.onLoad} onError={onError} />
        </button>
      </span>
      {open && <ImageLightbox src={src} name={label ?? 'Image'} onClose={() => setOpen(false)} />}
    </>
  )
}

/** A picture the phone shows as its address says: one from the web, or a `data:` picture. */
export function WebImage({ src, alt, title }: { src: string; alt?: string; title?: string }) {
  const frame = useShownFrame(src, { src })
  const [broken, setBroken] = useState(false)
  if (broken) {
    return (
      <span className={`${frame.className} is-failed`} style={frame.style}>
        <PictureNotShown label={alt?.trim() || 'Image'} title={title} />
      </span>
    )
  }
  return <ShownPicture frame={frame} src={src} alt={alt} title={title} onError={() => setBroken(true)} />
}

/** An image in a reply's Markdown that lives on the computer (a file's path), or a `data:` picture. */
export function ReplyMarkdownImage({ src, alt, title }: { src: string; alt?: string; title?: string }) {
  const source = useContext(ThreadPicturesContext)
  const messageId = useContext(ReplyImageMessage)
  if (isPictureDataUrl(src)) return <WebImage src={src.trim()} alt={alt} title={title} />
  const path = localImagePath(src)
  const label = alt?.trim() || (path ? fileNameOf(path) : 'Image')
  if (!path) return <PictureNotShown label={label} />
  if (!source?.replyImage || !messageId) return <PictureNotShown label={label} title={path} />
  return <RemoteReplyImage key={path} source={source} messageId={messageId} src={src} path={path} label={label} />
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
  // The same box in every state, so the words around it never move.
  const frame = useShownFrame(key, { path })
  // Bytes that turned out not to draw say so in the same place.
  const [brokenUrl, setBrokenUrl] = useState<string>()
  if (image.step === 'ready' && brokenUrl !== image.url) {
    return <ShownPicture frame={frame} src={image.url} alt={label} title={path} onError={() => setBrokenUrl(image.url)} />
  }
  if (image.step === 'ready' || image.step === 'failed') {
    return (
      <span className={`${frame.className} is-failed`} style={frame.style}>
        <PictureNotShown label={label} title={path} {...failure(image, key, source.computer, REPLY_IMAGE_MAX_BYTES)} />
      </span>
    )
  }
  return <PictureLoading boxRef={setBox} label={label} title={path} computer={source.computer} frame={frame} />
}

/**
 * The picture's place while it is read: a quiet box of its size (rulebook §9: no spinner outside buttons), which fades
 * in after a moment and, once reading takes long, says where the picture is coming from.
 */
function PictureLoading({ boxRef, label, title, computer, frame }: { boxRef?: (element: HTMLElement | null) => void; label: string; title?: string; computer: string; frame: Frame }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_PICTURE_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <span ref={boxRef} className={`${frame.className} is-loading`} style={frame.style} role="img" aria-busy="true" aria-label={`${label} (loading)`} title={title}>
      {slow && (
        <span className="m-md-picture__slow" aria-hidden>
          Loading from {computer}
        </span>
      )}
    </span>
  )
}

/** Whether a picture of a reply is worth a preview: one that is shown, and no badge or icon in a line of its words. */
export function hasPreview(src: string, size?: PictureSize): boolean {
  if (size) return size.height > IN_LINE_HEIGHT
  return isThreadPictureSource(src) || (!LIKELY_IN_LINE.test(src) && !!safeHref(src)?.startsWith('http'))
}

/**
 * A reply's picture as a small preview, in the row of an answer that is not open: as wide as its shape asks, within
 * limits. It is read as the reply itself reads it, once for both; one that can't be shown is a picture's icon here.
 */
export function PicturePreview({ messageId, src, size }: { messageId: string; src: string; size?: PictureSize }) {
  const source = useContext(ThreadPicturesContext)
  const [box, setBox] = useState<HTMLElement | null>(null)
  const near = useNearViewport(box)
  const path = isPictureDataUrl(src) ? null : localImagePath(src)
  const read = path === null ? undefined : source?.replyImage
  const image = usePicture(source && path !== null ? replyKey(source, messageId, path) : `none\n${src}`, read && (() => read(messageId, src)), near)
  const [broken, setBroken] = useState(false)
  const shown = path === null ? src.trim() : image.step === 'ready' ? image.url : undefined
  return (
    <span ref={setBox} className="m-tl-row-picture" style={size && { aspectRatio: `${size.width} / ${size.height}` }}>
      {shown && !broken ? <img src={shown} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} /> : (broken || image.step === 'failed') && <ImageIcon size={16} />}
    </span>
  )
}

/**
 * An image of a message (the person's own) that the thread sent without its bytes, as a tile of the message's row:
 * read from the computer once near the view, then shown and opened like the others. While it is read the tile holds
 * its place; one that can't be shown says why in its title, and a tap reads it again when that may help. `onOpen` gets
 * the picture's address.
 */
export function MessageAttachmentImage({ messageId, queued = false, index, name, onOpen }: { messageId: string; queued?: boolean; index: number; name: string; onOpen: (src: string) => void }) {
  const source = useContext(ThreadPicturesContext)
  const [box, setBox] = useState<HTMLElement | null>(null)
  const near = useNearViewport(box)
  const read = source?.messageImage
  const key = source ? messageImageKey(source, messageId, index) : `none\n${messageId}\n${index}`
  const image: PictureLoad = usePicture(key, read && (() => read(messageId, index, queued)), near)
  const [brokenUrl, setBrokenUrl] = useState<string>()
  if (image.step === 'ready' && brokenUrl !== image.url) {
    const url = image.url
    return (
      <span className="m-tl-tile-slot" onErrorCapture={() => setBrokenUrl(url)}>
        <AttachmentTile kind="picture" name={name} src={url} onOpen={() => onOpen(url)} />
      </span>
    )
  }
  if (read && (image.step === 'idle' || image.step === 'loading' || image.step === 'waiting')) {
    return (
      <span ref={setBox} className="m-tl-tile-slot is-loading" role="img" aria-busy="true" aria-label={`${name} (loading)`} title={name}>
        <AttachmentTile kind="picture" name={name} />
      </span>
    )
  }
  const { why, onRetry } = failure(image, key, source?.computer ?? 'the computer')
  const label = why ? `${name} (can't be shown: ${why})` : `${name} (can't be shown)`
  return onRetry ? (
    <button type="button" className="m-tl-tile-slot is-failed" aria-label={`Retry ${label}`} title={why ?? name} onClick={onRetry}>
      <AttachmentTile kind="picture" name={name} />
    </button>
  ) : (
    <span className="m-tl-tile-slot is-failed" role="img" aria-label={label} title={why ?? name}>
      <AttachmentTile kind="picture" name={name} />
    </span>
  )
}
