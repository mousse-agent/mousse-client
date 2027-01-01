// Pictures in a bot's chat on the phone, after the desktop's BotImages.tsx and imageSources.ts: a
// rounded thumbnail in a box that never changes (so nothing moves when it loads), and a tap opens it large. An
// attached image (the computer marks it `image`) is read from the computer once, in parts
// (`bots.chat.attachment`); a computer without that method shows the file's name instead, and a file
// that can't be read shows its name in the box. A picture a reply names by its full path in the bot's
// files folder is read from there the same way (`bots.chat.file`); a path anywhere else shows its name.
// A `data:` PNG, JPEG, GIF or WebP in a reply shows as it is. A picture from the web in a bot's reply or card is read by
// its computer (`bots.chat.webPicture`), never by this phone: loading it here would tell its website who read the chat
// and when. Any other web address, and one from a computer without that method, is a link that opens in the browser.
// SVG never shows.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type SyntheticEvent } from 'react'
import { botFileRef, isBotsUnsupported, WebPictureError, type BotAttachmentImage, type BotChatFile, type BotChatMessage, type BotFile, type BotFileInfo, type ComputerBots } from '../../connection/bots'
import { SHOWN_IMAGE_TYPES } from '../../connection/threadPictures'
import { webImageAddress } from '../../connection/webImageAddress'
import { isLinkDown } from '../../connection/types'
import { localImagePath } from '../timeline/replyImageSources'
import { Image as ImageIcon, Paperclip, Share } from '../components/icons'
import { openLink } from '../timeline/actions'
import { botFileMediaKey, botSentMediaKey, cachedBotFile, isBotFileKept, keepBotFile, onBotFileKeptChange, openBotFile, shareBotFile, storeBotFile, viewBotFile, type StoredBotFile } from './saveBotFile'
import { announce } from '../lib/messageShare'
import { ImageLightbox } from '../timeline/ImageLightbox'
import { LIKELY_IN_LINE, pictureFrame, useShownFrame } from '../timeline/pictureFrame'
import { PICTURE_RETRIES, RETRY_DELAYS_MS } from '../timeline/pictureStore'
import { HugeiconsIcon } from '@hugeicons/react'
import { attachmentIconOf } from '../components/AttachmentTile'
import { BotFileCard, BotVideo, copyImageAction, FileHold, openShareActions, storedActions, type FileAction } from './BotFilePreviews'
import { botFileInfo, botFileKind, currentBotFileInfo, fileAnchor, useBotFileInfo, versionedKey } from './botFiles'
import { UploadMark, useUploadPhase, type UploadPhase } from '../components/UploadMark'
import { durationText } from '../components/AttachmentTile'
import { isVideoFile } from '../lib/pendingFiles'
import { heldFileUrl, holdFileUrl, releaseFileUrl } from '../lib/fileUrls'
import { BoundedCache } from '../lib/boundedCache'
import { knownVideoPreview, videoPreviewOf, type VideoPreview } from '../lib/videoPreview'

/** Where a message still on its way stands. */
export type UploadState = 'sending' | 'waiting' | 'failed'

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])
const DATA_IMAGE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i

export type BotImageSource = { kind: 'data'; url: string } | { kind: 'link'; url: string } | { kind: 'file'; ref: string } | { kind: 'blocked' }

/** True when a file name ends in a type the chat shows as a picture. */
export function isImageFile(name: string): boolean {
  const extension = /\.([a-z0-9]+)$/i.exec(name.trim())?.[1]?.toLowerCase()
  return extension !== undefined && IMAGE_EXTENSIONS.has(extension)
}

/** A message's file the phone can read as a picture: the computer marks it `image` (older ones send no type: never). */
export const isImageAttachment = (file: BotChatFile): boolean => file.image === true && isImageFile(file.name)

/**
 * What an image's `src` in a bot chat may show as. A path on the computer is read from there only when it is in the
 * files folder of `botId` (`file`, its place there); any other path can't be read from here.
 */
export function botImageSource(src: string | undefined | null, botId?: string): BotImageSource {
  const value = src?.trim() ?? ''
  if (/^data:/i.test(value)) return DATA_IMAGE.test(value) ? { kind: 'data', url: value } : { kind: 'blocked' }
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      return url.protocol === 'http:' || url.protocol === 'https:' ? { kind: 'link', url: url.toString() } : { kind: 'blocked' }
    } catch {
      return { kind: 'blocked' }
    }
  }
  const path = botId ? localImagePath(value) : null
  const ref = path ? botFileRef(path, botId!) : undefined
  return ref ? { kind: 'file', ref } : { kind: 'blocked' }
}

/** What a thumbnail shows: a downscaled copy, or the original when it is small or can't be scaled (`original`). */
/** `release`: the picture is the phone's own file's shared URL (`fileUrls.ts`), given back instead of revoked. */
/** `unsupported`: its computer has no method to read this kind of picture. */
type FileImage = { url?: string; original?: true; bytes?: number; failed?: true; unsupported?: true; release?: () => void; animated?: true; still?: true }

/**
 * A GIF at most this large shows as it is, so it animates in the chat (only while on screen); a larger one shows a still
 * frame with a play mark, and animates in the viewer.
 */
export const GIF_ANIMATED_BYTES = 8 * 1024 * 1024

/** Images read once per app run: a chat's copies never change. Kept small: a phone has little memory. */
const fileImages = new Map<string, FileImage>()
const loading = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()
/**
 * At most this many thumbnails and this many bytes; the least recently shown go first. Full-size pictures are kept
 * apart, fewer of them (`FULL_IMAGE_LIMITS`).
 */
export const BOT_IMAGE_LIMITS = { entries: 60, bytes: 24 * 1024 * 1024 } as const
/**
 * Full-size pictures kept for the viewer, by their thumbnail's key: the last few opened (or read whole for their
 * thumbnail), within a byte budget, so opening one again is instant. One alone over the budget is not kept.
 */
export const FULL_IMAGE_LIMITS = { entries: 4, bytes: 32 * 1024 * 1024 } as const
/** Most recently used last. */
const fullImages = new Map<string, Blob>()
let fullBytes = 0
/** Full-size reads under way, by key: a viewer closed and opened again meanwhile joins the read, never starts another. */
interface FullReading { done: Promise<Blob>; progress?: [number, number]; listeners: Set<(received: number, size: number) => void> }
const fullReads = new Map<string, FullReading>()

function keepFull(key: string, blob: Blob): void {
  const old = fullImages.get(key)
  if (old) { fullBytes -= old.size; fullImages.delete(key) }
  if (blob.size > FULL_IMAGE_LIMITS.bytes) return
  fullImages.set(key, blob)
  fullBytes += blob.size
  for (const [oldest, kept] of fullImages) {
    if (fullImages.size <= FULL_IMAGE_LIMITS.entries && fullBytes <= FULL_IMAGE_LIMITS.bytes) break
    fullImages.delete(oldest)
    fullBytes -= kept.size
  }
}

/** Lets go of the kept full-size picture under `key`; with `only`, just when that is the one kept (a newer stays). */
function dropFull(key: string, only?: Blob): void {
  const kept = fullImages.get(key)
  if (!kept || (only && kept !== only)) return
  fullImages.delete(key)
  fullBytes -= kept.size
}

/**
 * The picture under `key` was read again for its thumbnail, so it may have changed: the kept full picture goes, and a
 * full read still under way is no longer joined or kept (a viewer showing it gets its result all the same).
 */
function supersedeFull(key: string): void {
  dropFull(key)
  fullReads.delete(key)
  fullVersions.set(key, (fullVersions.get(key) ?? 0) + 1)
}

/** How many times each key's picture was read again for its thumbnail (`supersedeFull`): a read from before is out of date. */
const fullVersions = new Map<string, number>()

/** A viewer drew `blob`, read while the picture under `key` was at `version`: kept, unless out of date meanwhile. */
function drawnFull(key: string, version: number, blob: Blob): void {
  if ((fullVersions.get(key) ?? 0) === version) keepFull(key, blob)
}

/** The kept full-size picture under `key`, now the most recently used. */
function keptFull(key: string): Blob | undefined {
  const blob = fullImages.get(key)
  if (blob) { fullImages.delete(key); fullImages.set(key, blob) }
  return blob
}

/** Reads the full-size picture under `key`, or joins the read already under way; `onProgress` hears how far it got. */
function readFullImage(key: string, read: FullRead, onProgress: (received: number, size: number) => void): { done: Promise<Blob>; stop: () => void } {
  let entry = fullReads.get(key)
  if (!entry) {
    const made: FullReading = { done: undefined as unknown as Promise<Blob>, listeners: new Set() }
    made.done = read((received, size) => {
      made.progress = [received, size]
      for (const listener of made.listeners) listener(received, size)
    }).then(
      // Kept only once a viewer has drawn it (`drawnFull`): bytes nobody saw drawn may not be a picture at all.
      (blob) => { if (fullReads.get(key) === made) fullReads.delete(key); return blob },
      (error: unknown) => { if (fullReads.get(key) === made) fullReads.delete(key); throw error },
    )
    fullReads.set(key, made)
    entry = made
  }
  const joined = entry
  joined.listeners.add(onProgress)
  if (joined.progress) onProgress(...joined.progress)
  return { done: joined.done, stop: () => joined.listeners.delete(onProgress) }
}

/** Thumbnails are decoded no larger than this on their longer side, in pixels (twice the largest shown box). */
const THUMB_EDGE = 480
/** The same for a picture in a reply's words, which is as wide as they are. */
const INLINE_EDGE = 960
let keptBytes = 0
/** Thumbnails on screen now, by key: never evicted while shown; the budget is applied again when they leave. */
const mounted = new Map<string, number>()
/** One number per computer, in the key, so two computers' chats with the same ids don't share pictures. */
const computerIds = new WeakMap<ComputerBots, number>()
let nextComputerId = 0
const computerId = (bots: ComputerBots) => {
  let id = computerIds.get(bots)
  if (id === undefined) computerIds.set(bots, (id = nextComputerId++))
  return id
}
/** Computers without `bots.chat.attachment`: their images show as name pills, without asking again. */
const noAttachments = new WeakSet<ComputerBots>()

function forget(key: string): void {
  const image = fileImages.get(key)
  if (!image) return
  if (image.release) image.release()
  else if (image.url) URL.revokeObjectURL(image.url)
  keptBytes -= image.bytes ?? 0
  fileImages.delete(key)
  loading.delete(key)
}

/** Drops the least recently shown thumbnails not on screen until the cache is within its limits. */
function evict(keep?: string): void {
  let dropped = false
  for (const oldest of [...fileImages.keys()]) {
    if (fileImages.size <= BOT_IMAGE_LIMITS.entries && keptBytes <= BOT_IMAGE_LIMITS.bytes) break
    if (oldest === keep || mounted.has(oldest)) continue
    forget(oldest)
    dropped = true
  }
  // A thumbnail away from the screen whose picture went shows a box; it is read again when it comes back.
  if (dropped && keep === undefined) for (const listener of listeners) listener()
}

function remember(key: string, image: FileImage): void {
  // Each key is read once (`loading` keeps its promise), so nothing is replaced here.
  fileImages.set(key, image)
  keptBytes += image.bytes ?? 0
  // The newest is kept even when it alone is over the byte budget: it is the one on screen.
  evict(key)
  for (const listener of listeners) listener()
}

/** Moves a picture to the most recently shown end, so a long chat drops the pictures scrolled away first. */
function touch(key: string): FileImage | undefined {
  const image = fileImages.get(key)
  if (image) { fileImages.delete(key); fileImages.set(key, image) }
  return image
}

/**
 * A downscaled copy for the thumbnail, so a 12-megapixel photo is not decoded at full size in a
 * small box. Undefined when the picture is already small or the webview can't scale it; the original is shown then.
 * `still`: always a drawn copy (a large GIF's first frame, never the animated original), at most `edge` on its long side.
 */
export async function scaledThumbnail(blob: Blob, edge = THUMB_EDGE, still = false): Promise<Blob | undefined> {
  if (typeof createImageBitmap !== 'function') return undefined
  const offscreen = typeof OffscreenCanvas === 'function'
  if (!offscreen && !still) return undefined
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await createImageBitmap(blob)
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
    if (!(scale < 1) && !still) return undefined
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    let thumb: Blob | null
    if (offscreen) {
      const canvas = new OffscreenCanvas(width, height)
      const context = canvas.getContext('2d')
      if (!context) return undefined
      context.drawImage(bitmap, 0, 0, width, height)
      thumb = await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 })
    } else {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) return undefined
      context.drawImage(bitmap, 0, 0, width, height)
      thumb = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85))
    }
    bitmap.close()
    bitmap = undefined
    return thumb && (still || thumb.size < blob.size) ? thumb : undefined
  } catch {
    return undefined
  } finally {
    bitmap?.close()
  }
}

/** Pictures read and scaled at once, at most: a long chat opened at once does not decode every picture together. */
const MAX_READS = 3
interface Lane { reading: number; waiting: Array<() => void> }
const filesLane: Lane = { reading: 0, waiting: [] }
/** Pictures from the web have turns of their own, so a slow website holds up no picture of the computer's. */
const webLane: Lane = { reading: 0, waiting: [] }

/** A queued read whose thumbnails all left the screen (or the chat) before its turn: it never starts. */
const CANCELLED = new Error('cancelled')

async function oneAtATime<T>(lane: Lane, work: () => Promise<T>, wanted: () => boolean): Promise<T> {
  if (lane.reading >= MAX_READS) await new Promise<void>((resolve) => lane.waiting.push(resolve))
  lane.reading++
  try {
    if (!wanted()) throw CANCELLED
    return await work()
  } finally {
    lane.reading--
    lane.waiting.shift()?.()
  }
}

/** Reads a picture from the computer: an attached image, or a picture in the bot's files folder. */
/**
 * A picture read from the computer; `drawn`: drawn smaller there, so viewing it large reads it again whole. `edge`: the
 * most its thumbnail's longer side takes, when not `THUMB_EDGE`.
 * `onProgress` hears the bytes read so far and the picture's size, where the read can tell.
 */
type PictureRead = (onProgress?: (received: number, size: number) => void) => Promise<{ mimeType: string; bytes: Uint8Array; drawn?: boolean; edge?: number }>
/** A full-size picture read for the viewer. */
type FullRead = (onProgress: (received: number, size: number) => void) => Promise<Blob>

/**
 * `unsupported`: the computer has no method to read this kind of picture. `attempt`: how often it was read again after
 * the computer did not give it.
 */
function loadFileImage(key: string, readPicture: PictureRead, unsupported?: () => void, attempt = 0): Promise<void> {
  const known = loading.get(key)
  if (known) return known
  let notRead = true
  const read = (async () => {
    try {
      const shown = await oneAtATime(key.startsWith(WEB_KEY) ? webLane : filesLane, async () => {
        const image = await readPicture()
        notRead = false
        const blob = new Blob([image.bytes as BlobPart], { type: image.mimeType })
        // Only the thumbnail is kept; the original goes once it is scaled. A small GIF is kept as it is, to animate.
        const gif = image.mimeType.toLowerCase() === 'image/gif'
        const small = image.bytes.length <= GIF_ANIMATED_BYTES
        const thumb = gif && small ? undefined : await scaledThumbnail(blob, image.edge, gif)
        // A large GIF is only ever its first frame: never the animated original held whole.
        if (gif && !small && !thumb) throw new Error('This GIF can’t be drawn on this phone.')
        // The whole picture, read for its thumbnail: the viewer shows it at once, while it is among the last few.
        // Read again (let go, or written again at its place under the same key): a full picture kept from before goes.
        supersedeFull(key)
        if (thumb && !image.drawn) keepFull(key, blob)
        return { blob: thumb ?? blob, original: !thumb && !image.drawn, animated: gif && !thumb, still: gif && !!thumb }
      }, () => mounted.has(key))
      remember(key, {
        url: URL.createObjectURL(shown.blob),
        ...(shown.original ? { original: true as const } : {}),
        ...(shown.animated ? { animated: true as const } : {}),
        ...(shown.still ? { still: true as const } : {}),
        bytes: shown.blob.size,
      })
    } catch (error) {
      // Read again when a thumbnail of it comes near the screen.
      if (error === CANCELLED) { loading.delete(key); return }
      const web = key.startsWith(WEB_KEY)
      if (isBotsUnsupported(error)) {
        unsupported?.()
        // The computer may be updated while the app runs: asked again when it next comes near, or the link opens.
        if (web) loading.delete(key)
      }
      // Not read: read again soon while it is near the screen, a few times, as a thread's pictures are, then when it
      // next comes near. With the link down only once it opens (`BotLinkOpen`): asking would try to connect each time.
      // Read but not drawn: left so.
      else if (notRead) {
        loading.delete(key)
        if (attempt < PICTURE_RETRIES && !isTooLarge(error) && !(error instanceof WebPictureError) && !isLinkDown(error))
          setTimeout(() => { if (mounted.has(key)) void loadFileImage(key, readPicture, unsupported, attempt + 1) }, RETRY_DELAYS_MS[attempt])
      }
      remember(key, { failed: true, ...(web && isBotsUnsupported(error) ? { unsupported: true as const } : {}) })
    }
  })()
  loading.set(key, read)
  return read
}

/** Whether the link to the chat's computer is open: a picture that failed while it was down is read once it opens. */
export const BotLinkOpen = createContext(true)

/**
 * A thumbnail's picture. It is read, and kept from eviction, only while `visible` (near the screen),
 * so a long chat holds the pictures around what the reader sees, within the budget for the rest.
 */
function useFileImage(key: string, read: PictureRead, visible: boolean, unsupported?: () => void): FileImage | undefined {
  const [image, setImage] = useState(() => touch(key))
  useEffect(() => {
    const update = () => setImage(fileImages.get(key))
    listeners.add(update)
    update()
    return () => { listeners.delete(update) }
  }, [key])
  useEffect(() => {
    if (!visible) return undefined
    mounted.set(key, (mounted.get(key) ?? 0) + 1)
    touch(key)
    void loadFileImage(key, read, unsupported)
    return () => {
      const count = (mounted.get(key) ?? 1) - 1
      if (count > 0) mounted.set(key, count)
      else {
        mounted.delete(key)
        evict()
      }
    }
    // `read` and `unsupported` read what `key` names: a new key, not a new function, means another picture.
  }, [key, visible])
  const open = useContext(BotLinkOpen)
  useEffect(() => { if (open && visible) void loadFileImage(key, read, unsupported) }, [open])
  return image
}

/**
 * Where the webview can't tell what is near the screen, this many thumbnails at once count as near
 * (the attachment limit keeps them within the budget); the rest wait for a tap.
 */
export const UNOBSERVED_NEAR = 12
let unobservedLeft = UNOBSERVED_NEAR

/** Whether an element is on or near the screen, or near the edge of a row it can be swiped in from. */
export function useNearScreen(): [(element: Element | null) => void, boolean] {
  const [element, setElement] = useState<Element | null>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (typeof IntersectionObserver !== 'undefined' || !unobservedLeft) return undefined
    unobservedLeft--
    setNear(true)
    return () => { unobservedLeft++ }
  }, [])
  useEffect(() => {
    if (!element || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver((entries) => setNear(entries.some((entry) => entry.isIntersecting)), { rootMargin: '600px 0px', scrollMargin: '0px 400px' } as IntersectionObserverInit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [setElement, near]
}

/** Whether `element` is on the screen now (an animated GIF away from it is not drawn). True where that can't be told. */
function useOnScreen(element: Element | null): boolean {
  const [shown, setShown] = useState(true)
  useEffect(() => {
    if (!element || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver((entries) => setShown(entries.some((entry) => entry.isIntersecting)))
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return shown
}

/** Forgets the pictures read so far. Tests start clean. */
export function resetBotFileImages(): void {
  for (const key of [...fileImages.keys()]) forget(key)
  loading.clear()
  mounted.clear()
  unobservedLeft = UNOBSERVED_NEAR
  for (const lane of [filesLane, webLane]) {
    lane.reading = 0
    lane.waiting.length = 0
  }
  keptBytes = 0
  sentVideos.clear()
  justSent.clear()
  for (const entry of earlyThumbs.values()) clearTimeout(entry.expiry)
  earlyThumbs.clear()
  earlyThumbsRunning = 0
  fullImages.clear()
  fullBytes = 0
  fullReads.clear()
  fullVersions.clear()
  tooLargeAttachments.clear()
}

/**
 * The full-size picture for the lightbox. One kept (`FULL_IMAGE_LIMITS`) shows at once; else the lightbox opens at once
 * on the thumbnail (`preview`) with how far the read got, and the full picture takes its place once read and decoded.
 * One that can't be read says so in place.
 */
function FullImage({ cacheKey, read, preview, name, onClose }: { cacheKey: string; read: FullRead; preview?: string; name: string; onClose: () => void }) {
  const [url, setUrl] = useState<string>()
  const [failed, setFailed] = useState(false)
  const [progress, setProgress] = useState<number>()
  /** The bytes shown: let go of if the webview can't draw them, so the next open reads the picture again. */
  const shown = useRef<Blob | undefined>(undefined)
  /** The picture's version when its read began: a result out of date by the time it is drawn is not kept. */
  const version = useRef(0)
  useEffect(() => {
    let live = true
    let made: string | undefined
    const show = (blob: Blob) => {
      made = URL.createObjectURL(blob)
      shown.current = blob
      setUrl(made)
    }
    setFailed(false)
    setProgress(undefined)
    version.current = fullVersions.get(cacheKey) ?? 0
    const kept = keptFull(cacheKey)
    let stop: (() => void) | undefined
    if (kept) show(kept)
    else {
      setUrl(undefined)
      const reading = readFullImage(cacheKey, read, (received, size) => { if (live && size > 0) setProgress(Math.min(received / size, 1)) })
      stop = reading.stop
      reading.done.then((blob) => { if (live) show(blob) }, () => { if (live) setFailed(true) })
    }
    return () => {
      live = false
      stop?.()
      shown.current = undefined
      if (made) URL.revokeObjectURL(made)
    }
  }, [cacheKey, read])
  const unreadable = useCallback(() => { if (shown.current) dropFull(cacheKey, shown.current) }, [cacheKey])
  // Only the read this viewer showed, from the version it began at.
  const drawn = useCallback(() => { if (shown.current) drawnFull(cacheKey, version.current, shown.current) }, [cacheKey])
  return <ImageLightbox src={url} failed={failed} name={name} onClose={onClose} preview={preview} progress={url ? undefined : progress} onUnreadable={unreadable} onDrawn={drawn} />
}

/** A picture from the web as a link, which opens in the browser. */
function WebPictureLink({ href, name, rootRef }: { href: string; name: string; rootRef?: (element: Element | null) => void }) {
  return (
    <a ref={rootRef} className="bot-image-link" href={href} onClick={(event) => { event.preventDefault(); openLink(href) }}>
      <ImageIcon size={13} aria-hidden /><span>{name}</span>
    </a>
  )
}

/** One thumbnail: the picture once there is one, an empty box while it loads, the name when it can't be shown. */
function Thumb({ url, readFull, fullKey, name, failed, className, style, rootRef, animated, still, href, onLoad }: {
  url?: string
  /** Its address, for one from the web: when it can't be shown, its box opens that in the browser. */
  href?: string
  onLoad?: (event: SyntheticEvent<HTMLImageElement>) => void
  /** How the full-size picture is read for the viewer, and the key it is kept under. */
  readFull?: FullRead
  fullKey?: string
  name?: string
  failed?: boolean
  className?: string
  style?: CSSProperties
  rootRef?: (element: Element | null) => void
  /** An animated GIF: drawn only while it is on screen, so one scrolled away stops. */
  animated?: boolean
  /** A GIF too large to animate here: its still frame, with a play mark. */
  still?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [broken, setBroken] = useState(false)
  const [box, setBox] = useState<Element | null>(null)
  const onScreen = useOnScreen(animated ? box : null)
  const setRoot = useCallback((element: Element | null) => { setBox(element); rootRef?.(element) }, [rootRef])
  const close = useCallback(() => setOpen(false), [])
  const label = name?.trim() || undefined
  const classes = `bot-image${className ? ` ${className}` : ''}`
  if (!url || broken) {
    const gone = failed || broken
    if (gone && href) {
      return (
        <a ref={rootRef} className={`${classes} is-empty is-failed`} style={style} href={href} aria-label={`${label ?? 'Image'} (can't be shown here). Open in browser`} onClick={(event) => { event.preventDefault(); openLink(href) }}>
          <ImageIcon size={16} aria-hidden /><span>{label ?? 'Image'}</span><span className="bot-image__open">Open in browser</span>
        </a>
      )
    }
    return (
      <span ref={rootRef} className={`${classes} is-empty${gone ? ' is-failed' : ''}`} style={style} role={gone ? 'img' : undefined} aria-label={gone ? `${label ?? 'Image'} (can't be shown)` : undefined}>
        {gone && <><ImageIcon size={16} aria-hidden /><span>{label ?? 'Image'}</span></>}
      </span>
    )
  }
  return (
    <>
      <button ref={setRoot} type="button" className={`${classes}${animated ? ' is-animated' : ''}`} style={style} aria-label={label ? `${still ? 'Play' : 'Open'} image: ${label}` : 'Open image'} onClick={() => setOpen(true)}>
        {(!animated || onScreen) && <img src={url} alt={label ?? ''} loading="lazy" decoding="async" draggable={false} onLoad={onLoad} onError={() => setBroken(true)} />}
        {still && <span className="bot-media__play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M7 4.8v14.4a1 1 0 0 0 1.52.85l11.2-7.2a1 1 0 0 0 0-1.7L8.52 3.95A1 1 0 0 0 7 4.8z" fill="currentColor" /></svg></span>}
      </button>
      {open && (readFull && fullKey !== undefined
        ? <FullImage cacheKey={fullKey} read={readFull} preview={url} name={label ?? 'Image'} onClose={close} />
        : <ImageLightbox src={url} name={label ?? 'Image'} onClose={close} />)}
    </>
  )
}

/**
 * A thumbnail of a picture read from the computer (`read`, kept under `cacheKey`) once it is near the screen. `pill`:
 * the computer can't send this kind of picture, so its name shows instead.
 */
function ReadThumb({ cacheKey, read, readFull: readWhole, name, className, style, pill, unsupported, hold, href, onLoad }: {
  cacheKey: string
  /** Its address, for one from the web: a computer that can't send it leaves it a link. */
  href?: string
  onLoad?: (event: SyntheticEvent<HTMLImageElement>) => void
  /** How it is read whole to view large, when that differs from `read` (which may hand over a smaller drawing). */
  readFull?: PictureRead
  /** Not read yet, though near: what the picture is (its key) is still being learned. */
  hold?: boolean
  read: PictureRead
  name: string
  className?: string
  style?: CSSProperties
  pill?: () => boolean
  unsupported?: () => void
}) {
  const [rootRef, onScreen] = useNearScreen()
  const [tapped, setTapped] = useState(false)
  const near = onScreen || tapped
  // A tap reads it at once, even before what it is is known.
  const image = useFileImage(cacheKey, read, onScreen ? near && !hold : near, unsupported)
  const readFull = useCallback<FullRead>(async (onProgress) => {
    const full = await (readWhole ?? read)(onProgress)
    return new Blob([full.bytes as BlobPart], { type: full.mimeType })
  }, [read, readWhole])
  // A badge in a line of words takes the room of its name when it can't be shown, as a link's.
  if (href && image?.failed && (image.unsupported || className?.includes('is-in-line'))) return <WebPictureLink rootRef={rootRef} href={href} name={name} />
  if (pill?.()) return <span className="bot-file-pill"><Paperclip size={12} aria-hidden />{name}</span>
  if (!near && !image?.url && typeof IntersectionObserver === 'undefined') {
    return (
      <button type="button" className={`bot-image is-empty${className ? ` ${className}` : ''}`} style={style} aria-label={`Load image: ${name}`} onClick={() => setTapped(true)}>
        <ImageIcon size={16} aria-hidden /><span>{name}</span>
      </button>
    )
  }
  return <Thumb rootRef={rootRef} url={image?.url} readFull={image?.original ? undefined : readFull} fullKey={cacheKey} name={name} failed={image?.failed} className={className} style={style} animated={image?.animated} still={image?.still} href={href} onLoad={onLoad} />
}

/** Attached pictures (`mediaKey`) the computer refused as too large to hand over as the message's file. */
const tooLargeAttachments = new Set<string>()

/** The computer hands an attached picture over whole only up to `MAX_BOT_IMAGE_BYTES`: a larger one says `too_large`. */
const isTooLarge = (error: unknown): boolean => (error as { code?: unknown } | undefined)?.code === 'too_large'

/**
 * How an attached picture is read: as the message's file (`bots.chat.attachment`), or, when it is too large for that
 * (a full-size photo or screenshot), from its place in the bot's files folder: drawn small for the box, whole to view.
 */
export function attachedPictureReads(bots: ComputerBots, botId: string, messageId: string, index: number, path?: string): { thumb: PictureRead; full: PictureRead } {
  const folder = path && bots.file ? bots as ComputerBots & { file: NonNullable<ComputerBots['file']> } : undefined
  const large = mediaKey(bots, botId, messageId, index)
  // `attachment`: how it is asked for as the message's file; `read`, from its place once that is refused as too large.
  const fallBack = (
    attachment: (onProgress?: (received: number, size: number) => void) => Promise<BotAttachmentImage>,
    read: (onProgress?: (received: number, size: number) => void) => Promise<BotFile>,
  ): PictureRead => async (onProgress) => {
    try {
      // One already refused as too large is read from its place straight away, never asked for again.
      if (folder && tooLargeAttachments.has(large)) throw Object.assign(new Error('Too large.'), { code: 'too_large' })
      return await attachment(onProgress)
    } catch (error) {
      if (!folder || !isTooLarge(error)) throw error
      tooLargeAttachments.add(large)
      // A computer that doesn't hand over its files folder: only this picture shows its name, never every picture.
      const file = await read(onProgress).catch((readError: unknown) => { throw isBotsUnsupported(readError) ? error : readError })
      if (!SHOWN_IMAGE_TYPES.has(file.mime)) throw new Error('This file can’t be shown here.')
      return { mimeType: file.mime, bytes: file.bytes, ...(file.drawn ? { drawn: true } : {}) }
    }
  }
  const whole = (onProgress?: (received: number, size: number) => void, first = false) =>
    folder!.file(botId, path!, SHOWN_IMAGE_TYPES, onProgress, undefined, first ? { first } : undefined)
  // The box shows it drawn as wide as the box by a computer that can (a few parts, not the whole picture).
  const small = () => (bots.attachmentPicture ? bots.attachmentPicture(botId, messageId, index, THUMB_EDGE) : bots.attachment(botId, messageId, index))
  const partsFirst = fallBack((onProgress) => bots.attachment(botId, messageId, index, onProgress, { first: true }), (onProgress) => whole(onProgress, true))
  // From a computer that hands a file over in one stream, the picture is read from its place in one go; when that
  // fails (other than stopped), it is read as the message's parts as before.
  const streamFirst: PictureRead = async (onProgress) => {
    let file: BotFile
    try {
      file = await whole(onProgress, true)
    } catch (error) {
      const stopped = error as { name?: unknown; code?: unknown } | undefined
      if (stopped?.name === 'AbortError' || stopped?.code === 'cancelled') throw error
      return partsFirst(onProgress)
    }
    if (!SHOWN_IMAGE_TYPES.has(file.mime)) throw new Error('This file can’t be shown here.')
    return { mimeType: file.mime, bytes: file.bytes }
  }
  return {
    thumb: fallBack(small, () => (folder!.filePicture ? folder!.filePicture(botId, path!, THUMB_EDGE) : whole())),
    // Read whole for the person (to view, open or share): ahead of thumbnails still being read.
    // Decided at the tap, not when the box was made: the computer's `net.info` is often not in yet when a chat opens.
    full: (onProgress) => (folder && bots.streamsFiles ? streamFirst : partsFirst)(onProgress),
  }
}

function FileThumb({ bots, botId, messageId, index, name, anchor, path }: { bots: ComputerBots; botId: string; messageId: string; index: number; name: string; anchor?: string; path?: string }) {
  const reads = useMemo(() => attachedPictureReads(bots, botId, messageId, index, path), [bots, botId, messageId, index, path])
  const read = reads.full
  const key = mediaKey(bots, botId, messageId, index)
  // Just sent from this phone: the upload's ring, now full, fades out over the picture, which stays as it was.
  const fading = useJustSent(key)
  const thumb = (
    <ReadThumb
      cacheKey={key}
      read={reads.thumb}
      readFull={reads.full}
      name={name}
      pill={() => noAttachments.has(bots)}
      unsupported={() => noAttachments.add(bots)}
    />
  )
  const actions = useMemo(() => pictureActions(name, async () => {
    const picture = await read()
    return { mime: picture.mimeType, bytes: picture.bytes }
  }), [name, read])
  return (
    <FileHold name={name} actions={actions} className="bot-media-slot" anchor={anchor}>
      {thumb}
      {fading && <UploadMark phase={{ kind: 'done' }} />}
    </FileHold>
  )
}

/** A picture's long-press menu: Open and Share it (it is read whole, then kept on the phone), and Copy image. */
function pictureActions(name: string, read: () => Promise<BotFile>): FileAction[] {
  return [
    ...openShareActions(name, storedActions(name, read)),
    copyImageAction(async () => {
      const picture = await read()
      return new Blob([picture.bytes as BlobPart], { type: picture.mime })
    }),
  ]
}

/**
 * A picture a reply names by its place in the bot's files folder (`fileRef`), read from there (`bots.chat.file`). Only
 * bytes the computer says are a PNG, JPEG, GIF or WebP show; anything else shows its name in the box.
 */
function FolderThumb({ bots, botId, fileRef, name, className, message, version, hold }: {
  bots: ComputerBots & { file: NonNullable<ComputerBots['file']> }
  botId: string
  fileRef: string
  name: string
  className?: string
  /** The message it belongs to, where its words don't say (a file attached to it). */
  message?: string
  /** What tells this file from one written again at its place (its size and first page), when known. */
  version?: string
  /** Its version is still being learned: it is read once that is known, under the key it keeps. */
  hold?: boolean
}) {
  const shownIn = useContext(BotImageMessage)
  const messageId = message ?? shownIn?.id ?? ''
  // In the words (no `className`): the shape its message gives, kept while it is drawn, so its box never changes.
  const [frame] = useState(() => (className ? {} : pictureFrame(shownIn?.pictures?.[fileRef])))
  const edge = className ? THUMB_EDGE : INLINE_EDGE
  const read = useCallback<PictureRead>(async (onProgress) => {
    // A file of another type is refused after its first page, not read whole. Read for the person: ahead of thumbnails.
    const file = await bots.file(botId, fileRef, SHOWN_IMAGE_TYPES, onProgress, undefined, { first: true })
    if (!SHOWN_IMAGE_TYPES.has(file.mime)) throw new Error('This file can’t be shown here.')
    return { mimeType: file.mime, bytes: file.bytes }
  }, [bots, botId, fileRef])
  // The box shows the picture drawn small by the computer (a few pages, not the whole file); it is read whole to view.
  const thumb = useCallback(async () => {
    const file = await folderThumbRead(bots, botId, fileRef, edge)
    if (!SHOWN_IMAGE_TYPES.has(file.mime)) throw new Error('This file can’t be shown here.')
    return { mimeType: file.mime, bytes: file.bytes, edge, ...(file.drawn ? { drawn: true } : {}) }
  }, [bots, botId, fileRef, edge])
  // Read per message: a new reply that names a picture the bot wrote again at the same place shows the new one. An
  // older reply shows the file as the phone read it; read again (after a restart, or once its copy was let go), it
  // shows the file as it is now, since the computer keeps no older copy.
  const actions = useMemo(() => pictureActions(name, async () => {
    const picture = await read()
    return { mime: picture.mimeType, bytes: picture.bytes }
  }), [name, read])
  return (
    <FileHold name={name} actions={actions} {...(className ? { className } : {})}>
      <ReadThumb cacheKey={folderThumbKey(bots, botId, messageId, fileRef, version)} read={thumb} readFull={read} name={name} hold={hold} {...frame} />
    </FileHold>
  )
}

/** Starts the key of a picture from the web: never a number either. */
const WEB_KEY = 'web\n'

/**
 * A picture from the web that message `messageId` of the bot shows, read by the bot's computer (`webPicture`): in the
 * words, or as a tile of a card's pictures (`className`). One that can't be read keeps its box, which opens its address.
 */
function WebThumb({ bots, botId, messageId, address, name, className }: { bots: ComputerBots & { webPicture: NonNullable<ComputerBots['webPicture']> }; botId: string; messageId: string; address: string; name: string; className?: string }) {
  const shownIn = useContext(BotImageMessage)
  const key = `${WEB_KEY}${computerId(bots)}\n${botId}\n${messageId}\n${address}`
  // The shape its message gives, kept while it is drawn. Without one: a likely badge in its line, a fixed box otherwise.
  const [sized] = useState(() => { const size = shownIn?.pictures?.[address]; return size && pictureFrame(size) })
  const { onLoad, ...shownFrame } = useShownFrame(key, { src: address })
  const frame = className ? {} : sized ?? shownFrame
  const edge = className ? THUMB_EDGE : INLINE_EDGE
  const reader = useCallback((width?: number): PictureRead => async (onProgress) => {
    const file = await bots.webPicture(botId, messageId, address, { ...(width ? { width } : { first: true }), ...(onProgress ? { onProgress } : {}) })
    return { mimeType: file.mime, bytes: file.bytes, edge, ...(file.drawn ? { drawn: true } : {}) }
  }, [bots, botId, messageId, address, edge])
  const actions = useMemo(() => [
    ...pictureActions(name, async () => {
      const picture = await reader()()
      return { mime: picture.mimeType, bytes: picture.bytes }
    }),
    { id: 'browser' as const, title: 'Open in browser', detail: new URL(address).hostname, run: () => void openLink(address) },
  ], [name, reader, address])
  const [thumb, full] = useMemo(() => [reader(edge), reader()], [reader, edge])
  return (
    <FileHold name={name} actions={actions} {...(className ? { className } : {})}>
      <ReadThumb cacheKey={key} read={thumb} readFull={full} name={name} href={address} {...frame} {...(className || sized ? {} : { onLoad })} />
    </FileHold>
  )
}

/** A folder picture's thumbnail key. The first part is never a number, so these keys never meet an attached image's. */
const folderThumbKey = (bots: ComputerBots, botId: string, messageId: string, path: string, version?: string): string =>
  `file\n${computerId(bots)}\n${botId}\n${messageId}\n${path}${version ? `\n${version}` : ''}`

/** A folder picture's thumbnail read early (`readFolderThumbEarly`), by computer, bot and place, until it is taken. */
const earlyThumbs = new Map<string, { read: Promise<BotFile>; info: Promise<BotFileInfo>; expiry?: ReturnType<typeof setTimeout> }>()
/** Early reads at once, at most: a chat opened at once does not read every picture together (as `MAX_READS`). */
const MAX_EARLY_THUMBS = 3
let earlyThumbsRunning = 0
/** How long an early read, once done, waits to be taken before it is let go. */
const EARLY_THUMB_KEPT_MS = 15_000
const earlyKey = (bots: ComputerBots, botId: string, path: string) => `${computerId(bots)}\n${botId}\n${path}`

/** A folder picture drawn small for its box (`filePicture`), or whole from a computer that can't draw it. */
function folderThumbRead(bots: ComputerBots & { file: NonNullable<ComputerBots['file']> }, botId: string, path: string, edge: number): Promise<BotFile> {
  if (edge !== THUMB_EDGE && bots.filePicture) return bots.filePicture(botId, path, edge)
  const key = earlyKey(bots, botId, path)
  const early = earlyThumbs.get(key)
  earlyThumbs.delete(key)
  // Taken: its bytes are not held on for the time an unused one waits.
  clearTimeout(early?.expiry)
  // Only while what the file is still comes from the ask it was read alongside: after the chat opened again (the
  // file may be another now), it is read again.
  if (early && early.info === currentBotFileInfo(bots, botId, path)) return early.read
  return bots.filePicture ? bots.filePicture(botId, path, THUMB_EDGE) : bots.file(botId, path, SHOWN_IMAGE_TYPES)
}

/**
 * Starts reading a folder picture's thumbnail while what the file is now (`info`) is still being learned, so its box
 * waits one round trip, not two. Both read the file as it is now, so the picture read matches the key it is kept
 * under. Only from a computer that draws pictures small, and a few at once. A failed read is let go at once.
 */
function readFolderThumbEarly(bots: ComputerBots & { file: NonNullable<ComputerBots['file']> }, botId: string, path: string, info: Promise<BotFileInfo>): void {
  const key = earlyKey(bots, botId, path)
  if (!bots.filePicture || earlyThumbs.has(key) || earlyThumbsRunning >= MAX_EARLY_THUMBS) return
  earlyThumbsRunning++
  const read = bots.filePicture(botId, path, THUMB_EDGE)
  const entry: { read: Promise<BotFile>; info: Promise<BotFileInfo>; expiry?: ReturnType<typeof setTimeout> } = { read, info }
  earlyThumbs.set(key, entry)
  const mine = () => earlyThumbs.get(key) === entry
  read.then(
    () => {
      earlyThumbsRunning = Math.max(0, earlyThumbsRunning - 1)
      if (mine()) entry.expiry = setTimeout(() => { if (mine()) earlyThumbs.delete(key) }, EARLY_THUMB_KEPT_MS)
    },
    () => {
      earlyThumbsRunning = Math.max(0, earlyThumbsRunning - 1)
      if (mine()) earlyThumbs.delete(key)
    },
  )
}

/** A message's picture its computer sends only from the files folder: one large box, as an attached picture shows. */
function FolderPicture({ bots, botId, path, name, anchor, messageId }: { bots: ComputerBots & { file: NonNullable<ComputerBots['file']> }; botId: string; path: string; name: string; anchor?: string; messageId?: string }) {
  const [rootRef, near] = useNearScreen()
  // A file written again at its place since (read again when the chat opens) is a new picture, not the one kept.
  const info = useBotFileInfo(bots, botId, path, near)
  const version = info?.head ? `${info.size ?? '?'}\n${info.head}` : undefined
  // The picture is read once what it is now is known (or can't be told), so it is read once, under its final key.
  const [learned, setLearned] = useState(!bots.fileInfo)
  const shownIn = useContext(BotImageMessage)
  const shownMessage = messageId ?? shownIn?.id ?? ''
  useEffect(() => {
    if (learned || !near) return undefined
    let live = true
    const done = () => { if (live) setLearned(true) }
    const asked = botFileInfo(bots, botId, path)
    if (asked) {
      // Not shown yet under the key it has now: its picture is read meanwhile, not after.
      const key = folderThumbKey(bots, botId, shownMessage, path, version)
      if (!fileImages.has(key) && !loading.has(key)) readFolderThumbEarly(bots, botId, path, asked)
      asked.then(done, done)
    } else done()
    return () => { live = false }
  }, [learned, near, bots, botId, path])
  return (
    <span ref={rootRef} className="bot-images" data-count={1} data-file-anchor={anchor}>
      <FolderThumb bots={bots} botId={botId} fileRef={path} name={name} className="bot-media-slot" hold={!learned} {...(messageId ? { message: messageId } : {})} {...(version ? { version } : {})} />
    </span>
  )
}

/** A message's attached images: one large, several in a small grid. A computer that can't send them shows name pills. */
export function BotImageFiles({ files, indexedFiles, skipIndices, bots, botId, messageId, clientRequestId }: {
  files?: BotChatFile[]
  /** A card's pictures: each by its place among the message's files, or its address on the web. */
  indexedFiles?: ReadonlyArray<{ name: string; index?: number; path?: string; web?: string }>
  skipIndices?: ReadonlySet<number>
  bots: ComputerBots
  botId: string
  messageId: string
  /** A message this phone sent: its request id, by which the files it sent are kept here. */
  clientRequestId?: string
}) {
  // The index is the file's place among all of the message's files, as the computer counts them. Pictures and videos
  // share the boxes, in the message's order, as they showed while they went up (`BotLocalImages`).
  const pills = noAttachments.has(bots)
  const media: Array<{ file: BotChatFile; index: number; web?: string }> = indexedFiles
    ? indexedFiles.map((entry) => ({ file: { name: entry.name, image: true as const, ...(entry.path ? { path: entry.path } : {}) } as BotChatFile, index: entry.index ?? -1, ...(entry.web ? { web: entry.web } : {}) }))
    : (files ?? []).flatMap((file, index) => (isMediaAttachment(file) && !skipIndices?.has(index) ? [{ file, index }] : []))
  // A computer that can't send pictures shows them by name; videos keep their box, as nothing is read for them.
  const boxed = pills ? media.filter((entry) => entry.web || isVideoAttachment(entry.file)) : media
  const named = pills ? media.filter((entry) => !entry.web && !isVideoAttachment(entry.file)) : []
  if (!media.length) return null
  return (
    <>
      {!!boxed.length && (
        <div className="bot-images" data-count={Math.min(boxed.length, 4)}>
          {boxed.map(({ file, index, web }, at) => {
            if (web) {
              return bots.webPicture
                ? <WebThumb key={`${at}:${web}`} bots={bots as ComputerBots & { webPicture: NonNullable<ComputerBots['webPicture']> }} botId={botId} messageId={messageId} address={web} name={file.name} className="bot-media-slot" />
                : <WebPictureLink key={`${at}:${web}`} href={web} name={file.name} />
            }
            const anchor = file.path ? fileAnchor(messageId, file.path) : undefined
            return isVideoAttachment(file)
              ? <VideoThumb key={`${index}:${file.name}`} bots={bots} botId={botId} messageId={messageId} {...(clientRequestId ? { clientRequestId } : {})} index={index} file={file} anchor={anchor} />
              : <FileThumb key={`${index}:${file.name}`} bots={bots} botId={botId} messageId={messageId} index={index} name={file.name} anchor={anchor} {...(file.path ? { path: file.path } : {})} />
          })}
        </div>
      )}
      {!!named.length && <BotOtherFiles files={named.map((entry) => entry.file)} images={false} bots={bots} botId={botId} />}
    </>
  )
}

/** Types of a file on this phone that the computer keeps as a picture the chat shows (`image`). */
const LOCAL_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** Whether a file this phone sends shows as a picture in the sent message: by its name, as the computer decides. */
export function isLocalImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  return isImageFile(file.name || '') && (!file.type || LOCAL_IMAGE_TYPES.has(file.type))
}

/** A video this phone sends: shown by its first frame, never by its name. */
export const isLocalVideoFile = (file: Pick<File, 'name' | 'type'>): boolean => isVideoFile(file)

/** A picture or video: shown as media, in the picture boxes. */
export const isLocalMediaFile = (file: Pick<File, 'name' | 'type'>): boolean => isLocalImageFile(file) || isLocalVideoFile(file)

/** A message's video, by its name: shown by its first frame when this phone has one, else a video box, never a chip. */
export const isVideoAttachment = (file: BotChatFile): boolean => !file.image && isVideoFile({ name: file.name, type: file.mime ?? '' })

/** A picture or video of a message: drawn in the picture boxes. */
export const isMediaAttachment = (file: BotChatFile): boolean => isImageAttachment(file) || isVideoAttachment(file)

function PlayMark() {
  return (
    <span className="bot-media__play" aria-hidden="true">
      <svg viewBox="0 0 24 24"><path d="M7 4.8v14.4a1 1 0 0 0 1.52.85l11.2-7.2a1 1 0 0 0 0-1.7L8.52 3.95A1 1 0 0 0 7 4.8z" fill="currentColor" /></svg>
    </span>
  )
}

/**
 * One picture or video in a bot chat's picture box, the same while it goes up and once it is sent, so nothing moves
 * when one takes the other's place: the picture (or the video's first frame) filling the box, a play mark and length
 * on a video, and the upload's mark over it while it goes up (`phase`). Local files and stored ones both draw it.
 */
export function BotMediaTile({ kind, src, name, durationMs, phase, onOpen, busy }: {
  kind: 'picture' | 'video'
  /** The picture, or the video's first frame; an empty box until there is one. */
  src?: string
  name: string
  durationMs?: number
  phase?: UploadPhase
  /** A tap: the picture large, or the video played. */
  onOpen?: () => void
  /** Being read to open: its progress, as a percent once known. */
  busy?: { percent?: number }
}) {
  const body = (
    <>
      {src && <img src={src} alt="" decoding="async" draggable={false} />}
      {kind === 'video' && !phase && !busy && <PlayMark />}
      {kind === 'video' && durationMs !== undefined && durationMs > 0 && <span className="bot-media__duration" aria-hidden="true">{durationText(durationMs)}</span>}
      {phase && <UploadMark phase={phase} name={name} />}
      {busy && <UploadMark phase={{ kind: 'sending', ...(busy.percent !== undefined ? { percent: busy.percent } : {}) }} name={name} />}
    </>
  )
  const label = kind === 'video' ? `Video: ${name}` : name
  if (onOpen && !phase) return <button type="button" className={`bot-image bot-media is-${kind}`} aria-label={`Open ${label}`} onClick={onOpen}>{body}</button>
  return <span className={`bot-image bot-media is-${kind}${phase ? ' is-local' : ''}`} role="img" aria-label={label}>{body}</span>
}

/** The file's picture, or its video's first frame and length, read on this phone and shared with the composer's tile. */
function useLocalMedia(file: File): { src?: string; durationMs?: number } {
  const video = isLocalVideoFile(file) && !isLocalImageFile(file)
  const [url, setUrl] = useState<string | undefined>(() => (video ? undefined : heldFileUrl(file)))
  const [preview, setPreview] = useState<VideoPreview | undefined>(() => (video ? knownVideoPreview(file) : undefined))
  useEffect(() => {
    if (video) {
      let live = true
      void videoPreviewOf(file).then((read) => { if (live) setPreview(read) })
      return () => { live = false }
    }
    setUrl(holdFileUrl(file))
    return () => releaseFileUrl(file)
  }, [file, video])
  return video ? { ...(preview?.poster ? { src: preview.poster } : {}), ...(preview?.durationMs !== undefined ? { durationMs: preview.durationMs } : {}) } : { ...(url ? { src: url } : {}) }
}

function LocalMedia({ file, phase }: { file: File; phase: UploadPhase }) {
  const media = useLocalMedia(file)
  return <BotMediaTile kind={isLocalImageFile(file) ? 'picture' : 'video'} name={file.name || 'file'} {...media} phase={phase} />
}

/**
 * The pictures and videos of a message still on its way, from the files on this phone: in the same boxes the sent
 * message's take (`BotImageFiles`), so nothing moves when they swap, with the upload's ring on each: the only sign it
 * is sending.
 */
export function BotLocalImages({ files, state, uploadKey, onRetry }: {
  files: readonly File[]
  /** Going up now, waiting for the computer, or not sent. */
  state: UploadState
  /** The message's key: how far its files have gone up is kept by it. */
  uploadKey?: string
  onRetry?: (key: string) => void
}) {
  const sending = useUploadPhase(state === 'sending' ? uploadKey : undefined)
  const media = files.filter(isLocalMediaFile)
  if (!media.length) return null
  const phase: UploadPhase = state === 'failed'
    ? { kind: 'failed', ...(onRetry && uploadKey ? { onRetry: () => onRetry(uploadKey) } : {}) }
    : state === 'waiting' ? { kind: 'waiting' } : sending
  return (
    <div className="bot-images" data-count={Math.min(media.length, 4)}>
      {media.map((file, index) => <LocalMedia key={index} file={file} phase={phase} />)}
    </div>
  )
}

/** What this phone knows of a video it sent, by its place in the sent message: its first frame and length. */
const sentVideos = new BoundedCache<string, VideoPreview>(24, 2_000_000, (_key, value) => 64 + (value.poster?.length ?? 0))
/** Media of messages that just arrived from this phone: their ring fades out once, then the box stays as it is. */
const justSent = new Set<string>()

/** Plays the done ring's fade once for `key`, when it just took the place of the message on its way. */
function useJustSent(key: string): boolean {
  const [fading] = useState(() => justSent.has(key))
  useEffect(() => {
    if (!fading) return undefined
    const timer = setTimeout(() => justSent.delete(key), 1500)
    return () => clearTimeout(timer)
  }, [fading, key])
  return fading
}

const mediaKey = (bots: ComputerBots, botId: string, messageId: string, index: number) => `${computerId(bots)}\n${botId}\n${messageId}\n${index}`

/**
 * Gives a message this phone just sent its pictures and videos from the files it sent, so they show at once, from the
 * same decoded picture, instead of an empty box while the computer's copy is read. `files` are in the order the
 * message carries them.
 */
export function keepSentBotImages(bots: ComputerBots, botId: string, message: BotChatFile[] | undefined, messageId: string, files: readonly File[]): void {
  if (!message?.length) return
  message.forEach((attachment, index) => {
    const file = files[index]
    if (!file) return
    const key = mediaKey(bots, botId, messageId, index)
    if (isVideoAttachment(attachment) && isLocalVideoFile(file)) {
      justSent.add(key)
      const known = knownVideoPreview(file)
      if (known) sentVideos.set(key, known)
      else void videoPreviewOf(file).then((read) => { sentVideos.set(key, read); for (const listener of listeners) listener() })
      return
    }
    if (!isImageAttachment(attachment) || !isLocalImageFile(file)) return
    justSent.add(key)
    if (fileImages.has(key) || loading.has(key)) return
    const url = holdFileUrl(file)
    if (!url) return
    loading.set(key, Promise.resolve())
    remember(key, { url, original: true, bytes: file.size, release: () => releaseFileUrl(file) })
  })
}

/** A video of a sent message: its first frame and length when this phone sent it, a video box otherwise; a tap plays it. */
function VideoThumb({ bots, botId, messageId, clientRequestId, index, file, anchor }: { bots: ComputerBots; botId: string; messageId: string; clientRequestId?: string; index: number; file: BotChatFile; anchor?: string }) {
  // Kept on this phone by its computer: one sent from here, or read once, plays from the copy kept here.
  const nodeId = useContext(BotFilesComputer)
  const cache: BotFilesCache | undefined = nodeId ? { nodeId, messageId, ...(clientRequestId ? { clientRequestId } : {}) } : undefined
  const key = mediaKey(bots, botId, messageId, index)
  const [preview, setPreview] = useState(() => sentVideos.get(key))
  useEffect(() => {
    // A frame the budget let go keeps showing here while the box is on screen; only a new one replaces it.
    const update = () => setPreview((shown) => sentVideos.get(key) ?? shown)
    listeners.add(update)
    setPreview(sentVideos.get(key))
    return () => { listeners.delete(update) }
  }, [key])
  const fading = useJustSent(key)
  return (
    <BotVideo
      bots={bots}
      botId={botId}
      file={file}
      anchor={anchor}
      {...(cache ? { cache, index } : {})}
      {...(preview ? { sent: preview } : {})}
      overlay={fading ? <UploadMark phase={{ kind: 'done' }} /> : undefined}
    />
  )
}

/** A size in plain words: 820 B, 12 KB, 3.4 MB. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

type SaveState =
  | { kind: 'idle' }
  | { kind: 'reading'; received: number; size?: number }
  | { kind: 'done'; stored: StoredBotFile }
  | { kind: 'failed'; reason: string; stored?: StoredBotFile }

/** How far a download has come, as a whole percent; undefined before the first page names the size. */
export function downloadPercent(received: number, size?: number): number | undefined {
  if (!size) return undefined
  return Math.min(100, Math.floor((received / size) * 100))
}

/** The computer (its node id) of the bot chat drawn inside it: its files are kept on this phone by it. */
export const BotFilesComputer = createContext<string | undefined>(undefined)

/** Where a message's files are kept on this phone (`mediaCache.ts`): its computer, its id, and for a message this phone sent, its request id. */
export interface BotFilesCache { nodeId: string; messageId: string; clientRequestId?: string }

/**
 * Reads a file of the bot's files folder from its computer, with how far the read has come, then shows it in the app
 * where it can be (`view`, a tap), opens it with the phone's app for its type (`open`, the menu) or shares it. A copy
 * kept on this phone opens with no read. Undefined when the file can't be read from here (no place there, or an older
 * Mousse).
 */
export function useBotFileOpen(file: BotChatFile, path: string | undefined, bots: (ComputerBots & { file: NonNullable<ComputerBots['file']> }) | undefined, botId: string, index: number, cache?: BotFilesCache, info?: BotFileInfo): { state: SaveState; run(action: 'view' | 'open' | 'share'): Promise<void> } | undefined {
  const [state, setState] = useState<SaveState>({ kind: 'idle' })
  // Another file stored since lets this one go: the chip stops saying it is downloaded.
  useEffect(() => onBotFileKeptChange(() => setState((now) => {
    if (now.kind === 'done' && !isBotFileKept(now.stored)) return { kind: 'idle' }
    if (now.kind === 'failed' && now.stored && !isBotFileKept(now.stored)) return { kind: 'failed', reason: now.reason }
    return now
  })), [])
  // The file was written again at its place since it was read: the copy read before is not opened for it.
  const version = info?.head
  const seen = useRef(version)
  useEffect(() => {
    if (seen.current && version && version !== seen.current) setState((now) => (now.kind === 'reading' ? now : { kind: 'idle' }))
    if (version) seen.current = version
  }, [version])
  async function fetchThen(action: 'view' | 'open' | 'share') {
    if (state.kind === 'reading' || !bots || !path) return
    // A file still kept is opened or shared again without reading it from the computer, even after that action failed.
    let stored = (state.kind === 'done' || state.kind === 'failed') && isBotFileKept(state.stored) ? state.stored : undefined
    try {
      // Sent from this phone, or read before: opened from the copy kept here, without reading it again.
      const kept = cache && versionedKey(botFileMediaKey(cache.nodeId, botId, cache.messageId, index, path), info)
      if (!stored && cache) {
        const sent = cache.clientRequestId ? [botSentMediaKey(cache.nodeId, botId, cache.clientRequestId, index)] : []
        stored = await cachedBotFile(file.name, [...sent, kept!])
      }
      if (!stored) {
        setState({ kind: 'reading', received: 0 })
        const read = await bots.file(botId, path, undefined, (received, size) => setState({ kind: 'reading', received, size }))
        stored = (kept && (await keepBotFile(kept, file.name, read))) || (await storeBotFile(file.name, read))
        announce(`Downloaded ${file.name}`)
      }
      setState({ kind: 'done', stored })
      if (action === 'view') await viewBotFile(stored)
      else if (action === 'open') await openBotFile(stored)
      else await shareBotFile(stored)
    } catch (error) {
      setState({ kind: 'failed', reason: error instanceof Error && error.message ? error.message : 'This file couldn’t be read. Try again.', ...(stored ? { stored } : {}) })
    }
  }
  return bots && path ? { state, run: fetchThen } : undefined
}

/**
 * A message's other files (and its images when they can't be shown), each as its small card (`BotFileCard`), in a row
 * that scrolls sideways when they don't all fit.
 */
export function BotOtherFiles({ files, images, bots, botId, message }: { files: BotChatFile[]; images: boolean; bots?: ComputerBots; botId: string; message?: { id: string; clientRequestId?: string; attachments?: readonly BotChatFile[] } }) {
  const nodeId = useContext(BotFilesComputer)
  const cache: BotFilesCache | undefined = nodeId && message ? { nodeId, messageId: message.id, ...(message.clientRequestId ? { clientRequestId: message.clientRequestId } : {}) } : undefined
  const messageId = message?.id
  const others = images ? files.filter((file) => !isMediaAttachment(file)) : files
  if (!others.length) return null
  const reader = bots?.file ? (bots as ComputerBots & { file: NonNullable<ComputerBots['file']> }) : undefined
  // A picture or GIF the computer doesn't send as an image (too large for that): read from the files folder.
  const isPicture = (file: BotChatFile) => !!reader && !!file.path && /^(?:image|gif)$/.test(botFileKind(file))
  const pictures = others.filter(isPicture)
  const cards = others.filter((file) => !isPicture(file))
  const anchorOf = (file: BotChatFile) => (messageId && file.path ? fileAnchor(messageId, file.path) : undefined)
  // Its place among the message's files (not only those shown here): what the copy kept on this phone is known by.
  const placeOf = (file: BotChatFile) => (message?.attachments ?? files).indexOf(file)
  return (
    <div className="bot-you-files">
      {pictures.map((file, index) => <FolderPicture key={`${index}:${file.name}`} bots={reader!} botId={botId} path={file.path!} name={file.name} anchor={anchorOf(file)} {...(messageId ? { messageId } : {})} />)}
      {!!cards.length && (
        <div className="bot-file-row">
          {cards.map((file, index) => <BotFileCard key={`${index}:${file.name}`} bots={bots} botId={botId} file={file} anchor={anchorOf(file)} index={placeOf(file)} {...(cache ? { cache } : {})} />)}
        </div>
      )}
    </div>
  )
}

/**
 * An image in a message's text: a `data:` picture as a thumbnail, a picture in the bot's files folder read from its
 * computer (when `bots` can read that folder), a picture from the web the same way in the bot's own posted words
 * (`BotWebPictures`) and a link to open in the browser elsewhere, anything else its name.
 */
export function BotMarkdownImage({ src, alt, bots, botId }: { src: string; alt?: string; bots?: ComputerBots; botId?: string }) {
  const source = botImageSource(src, bots?.file ? botId : undefined)
  const messageId = useContext(BotWebPictures)
  if (source.kind === 'data') return <Thumb url={source.url} name={alt} {...pictureFrame()} />
  if (source.kind === 'file' && bots?.file && botId) {
    const name = alt?.trim() || source.ref.split('/').pop() || 'Image'
    return <FolderThumb key={source.ref} bots={bots as ComputerBots & { file: NonNullable<ComputerBots['file']> }} botId={botId} fileRef={source.ref} name={name} />
  }
  if (source.kind === 'link') {
    const name = alt?.trim() || new URL(source.url).hostname
    const address = messageId === undefined || !bots?.webPicture ? null : webImageAddress(source.url)
    if (!address || !botId) return <WebPictureLink href={source.url} name={name} />
    // Still being written: its box waits for the posted message, which is what its computer hands a picture over for.
    if (!messageId) return <Thumb name={name} {...(LIKELY_IN_LINE.test(address) ? { className: 'm-md-picture is-in-line' } : pictureFrame())} />
    return <WebThumb key={address} bots={bots as ComputerBots & { webPicture: NonNullable<ComputerBots['webPicture']> }} botId={botId} messageId={messageId} address={address} name={name} />
  }
  return <span className="bot-image-link is-blocked" title="This image can't be shown here"><ImageIcon size={13} aria-hidden /><span>{alt?.trim() || 'Image'}</span></span>
}

/** The message whose words are drawn inside it: a picture from the files folder is kept per message, in the size it says. */
export const BotImageMessage = createContext<Pick<BotChatMessage, 'id' | 'pictures'> | undefined>(undefined)

/**
 * The posted message of the bot whose own words are drawn inside it: its computer hands over the pictures from the web
 * they show. Empty while they are still being written; undefined for anyone else's words, where one stays a link.
 */
export const BotWebPictures = createContext<string | undefined>(undefined)

/** The renderer to put in `MarkdownImageRenderer` for the chat of `botId`, whose files folder `bots` reads. */
export function useBotImageRenderer(bots: ComputerBots, botId: string) {
  return useMemo(() => (image: { src: string; alt?: string }) => <BotMarkdownImage src={image.src} alt={image.alt} bots={bots} botId={botId} />, [bots, botId])
}
