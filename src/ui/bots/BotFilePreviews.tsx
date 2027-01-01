// A bot chat's files beyond pictures (BotImages.tsx): a video's poster frame that plays full screen, the small card every
// other file has, with how it starts, and the long-press menu of each.
// Everything is read only near the screen. A video or a sound is read to the phone's disk a page at a time
// (`replyFiles.ts`, one file kept at a time), never whole in memory; a poster or a first page is made once and kept
// (`mediaThumbs.ts`).
import { useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode, type SyntheticEvent } from 'react'
import { Capacitor } from '@capacitor/core'
import { HugeiconsIcon } from '@hugeicons/react'
import { MAX_BOT_READ_BYTES, type BotChatFile, type BotFile, type BotFileInfo, type ComputerBots } from '../../connection/bots'
import type { FileStart } from '../../connection/fileStart'
import { attachmentIconOf, durationText } from '../components/AttachmentTile'
import { Copy, Download, ExternalLink, Globe, Image as ImageIcon, Pause, Play, Share } from '../components/icons'
import { OWN_TAPS_ATTRIBUTE } from '../components/MessageSelection'
import { Sheet } from '../components/Sheet'
import { UploadMark } from '../components/UploadMark'
import { useLongPress } from '../hooks/useLongPress'
import { botMediaKey, keepMediaThumb, mediaThumb, mediaThumbGeneration, useMediaThumb, type MediaThumb } from '../lib/mediaThumbs'
import { pauseOtherMedia } from '../lib/playOne'
import { pdfFirstPage } from '../lib/pdfThumb'
import {
  fetchReplyFile,
  fileSizeText,
  openReplyFile,
  openTypeOf,
  replyFileFailureLine,
  replyFileState,
  shareReplyFile,
  shownAddress,
  stopReplyFile,
  useReplyFile,
  type ReplyFileFailure,
  type ReplyFileLoad,
} from '../lib/replyFiles'
import { readVideoPreview, readVideoPreviewAt, videoFrame, type VideoPreview } from '../lib/videoPreview'
import { showToast } from '../toast/toastStore'
import { VideoViewer } from '../timeline/VideoViewer'
import { BotFilesComputer, BotMediaTile, downloadPercent, useBotFileOpen, useNearScreen, type BotFilesCache } from './BotImages'
import { botFileInfo, botFileKind, useBotFileInfo, versionedKey } from './botFiles'
import { botFileMediaKey, botSentMediaKey, opensInTab, openBotFile, shareBotFile, storeBotFile } from './saveBotFile'
import { hasCachedMedia } from '../lib/mediaCache'

/** A video at most this large gets its poster frame read on its own, near the screen; a larger one when it is played. */
export const VIDEO_POSTER_BYTES = 8 * 1024 * 1024
/** A PDF at most this large gets its first page drawn near the screen; a larger one shows its type icon. */
export const PDF_THUMB_BYTES = 10 * 1024 * 1024

type Reader = ComputerBots & { file: NonNullable<ComputerBots['file']> }
const readerOf = (bots: ComputerBots | undefined): Reader | undefined => (bots?.file ? (bots as Reader) : undefined)

/** What a file that could not be read from the computer says. */
export function botFileFailureLine(reason: ReplyFileFailure): string {
  const line = replyFileFailureLine(reason, 'the computer')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

// ---- One at a time ----

let queue: Promise<unknown> = Promise.resolve()
/** Thumbnails waiting or being made: whether each preview asking for it still wants it, and the Clear it follows. */
const making = new Map<string, { wishes: Set<() => boolean>; generation: number }>()
/** Files this phone read but can't draw (a video it can't decode, a PDF pdf.js can't): never read again this app run. */
const unmakeable = new Set<string>()

/**
 * Makes the thumbnail of `key` once, after any other being made: a chat with many files never reads them together.
 * `wanted` is asked when its turn comes: one no preview still wants (each left the screen, or the chat) is not read.
 * `make` throws only when the file couldn't be read (tried again next time it comes near), and gives undefined when it
 * was read but couldn't be drawn. A job begun before Clear media cache keeps nothing; a preview asking after Clear gets
 * a job of its own. Returns what lets go of this preview's wish.
 */
function makeThumb(key: string, make: () => Promise<MediaThumb | undefined>, wanted: () => boolean = () => true): () => void {
  const generation = mediaThumbGeneration()
  const joined = making.get(key)
  if (joined && joined.generation === generation) {
    joined.wishes.add(wanted)
    return () => joined.wishes.delete(wanted)
  }
  if (unmakeable.has(key) || mediaThumb(key)) return () => undefined
  const job = { wishes: new Set([wanted]), generation }
  making.set(key, job)
  const run = queue.then(async () => {
    try {
      if (job.generation !== mediaThumbGeneration() || ![...job.wishes].some((wish) => wish())) return
      const thumb = await make()
      // The media cache was cleared meanwhile: what was read before it is not kept again.
      if (job.generation !== mediaThumbGeneration()) return
      if (thumb && (thumb.src || thumb.pages)) keepMediaThumb(key, thumb)
      else unmakeable.add(key)
    } catch {
      // Not read (the link, the computer, a file still being written): tried again next time it comes near.
    } finally {
      if (making.get(key) === job) making.delete(key)
    }
  })
  queue = run
  return () => job.wishes.delete(wanted)
}

/** Draws what was read: undefined when this phone can't, so the file is not read again. */
async function drawn<T>(draw: () => Promise<T>): Promise<T | undefined> {
  try {
    return await draw()
  } catch {
    return undefined
  }
}

/** Forgets which files couldn't be drawn; tests start clean. */
export function resetMadeThumbs(): void {
  unmakeable.clear()
}

/** A video's poster and length, as a kept thumbnail. */
const posterThumb = (preview: VideoPreview): MediaThumb => ({
  ...(preview.poster ? { src: preview.poster } : {}),
  ...(preview.durationMs ? { durationMs: preview.durationMs } : {}),
})

/**
 * Which computer a kept thumbnail belongs to: its node id, the same across restarts; without one (no computer named
 * here), one for this app run only, so a thumbnail is never shown for another computer's file.
 */
function useThumbComputer(bots: ComputerBots): string {
  const nodeId = useContext(BotFilesComputer)
  if (nodeId) return `node:${nodeId}`
  let id = runComputers.get(bots)
  if (id === undefined) runComputers.set(bots, (id = `run:${runId}:${nextRunComputer++}`))
  return id
}
const runComputers = new WeakMap<ComputerBots, string>()
const runId = Math.random().toString(36).slice(2)
let nextRunComputer = 0

// ---- Read to the phone's disk ----

const computers = new WeakMap<ComputerBots, number>()
let nextComputer = 0
/**
 * The key of a bot file in the phone's file store (`replyFiles.ts`): with its size and first page, so a file written
 * again at its place is read again, not the old copy played.
 */
function diskKey(bots: ComputerBots, botId: string, path: string, info?: BotFileInfo): string {
  let id = computers.get(bots)
  if (id === undefined) computers.set(bots, (id = nextComputer++))
  return `bot\n${id}\n${botId}\n${path}\n${info?.size ?? '?'}\n${info?.head ?? ''}`
}

export interface BotDiskFile {
  load: ReplyFileLoad
  /** Undefined when the file can't be read from here. */
  fetch?: () => Promise<ReplyFileLoad>
  stop(): void
}

/** Where a message's file is kept on this phone across visits (`mediaCache.ts`): its message and its place among its files. */
export interface BotFileKept {
  cache: BotFilesCache
  index: number
}

/** The media cache key of a file: the copy this phone sent, when it is still kept, else the one read from the computer. */
async function keptKeyOf(kept: BotFileKept, botId: string, path: string, info?: BotFileInfo): Promise<string> {
  const { cache, index } = kept
  if (cache.clientRequestId) {
    const sent = botSentMediaKey(cache.nodeId, botId, cache.clientRequestId, index)
    if (await hasCachedMedia(sent)) return sent
  }
  return versionedKey(botFileMediaKey(cache.nodeId, botId, cache.messageId, index, path), info)
}

/**
 * A file of the bot's files folder read page by page to the phone (its disk in the app, memory on the web). With
 * `kept`, a copy this phone sent or read before opens from there, and a file read whole is kept for the next visit.
 */
export function useBotDiskFile(bots: ComputerBots | undefined, botId: string, file: BotChatFile, info?: BotFileInfo, kept?: BotFileKept): BotDiskFile {
  const key = bots && file.path ? diskKey(bots, botId, file.path, info) : `none\n${file.name}`
  const load = useReplyFile(key)
  // Stop before the read begins (its size or kept copy still being looked up) means it never begins.
  const starts = useRef(0)
  // Read under the key the file will keep: its size and first page are learned first, so the key never changes under a
  // read in progress (which would hide its progress and let Stop miss it).
  const fetch = bots?.filePieces && file.path
    ? async () => {
      const start = ++starts.current
      const known = info ?? await botFileInfo(bots, botId, file.path!)?.catch(() => undefined)
      const cacheKey = kept ? await keptKeyOf(kept, botId, file.path!, known).catch(() => undefined) : undefined
      const at = diskKey(bots, botId, file.path!, known)
      if (start !== starts.current) return replyFileState(at)
      return fetchReplyFile(
        at,
        { name: file.name, size: known?.size ?? 0 },
        (sink, signal) => bots.filePieces!(botId, file.path!, sink, signal),
        cacheKey ? { key: cacheKey, ...(known?.size !== undefined ? { size: known.size } : {}) } : undefined,
      )
    }
    : undefined
  return { load, ...(fetch ? { fetch } : {}), stop: () => { starts.current += 1; stopReplyFile(key) } }
}

/** Opens a file read to the phone: a type a browser shows safely in a new tab on the web, else the phone's app. */
async function openDiskFile(name: string, ready: Extract<ReplyFileLoad, { step: 'ready' }>): Promise<void> {
  if (!ready.uri && ready.url && opensInTab(ready.mimeType)) {
    const link = document.createElement('a')
    link.href = ready.url
    link.target = '_blank'
    link.rel = 'noopener'
    document.body.append(link)
    link.click()
    link.remove()
    return
  }
  await openReplyFile(name, ready)
}

// ---- Long-press menu ----

export interface FileAction {
  id: 'open' | 'share' | 'copy-image' | 'save-frame' | 'browser'
  title: string
  detail?: string
  run(): Promise<void> | void
}

const ICONS: Record<FileAction['id'], ReactNode> = {
  open: <ExternalLink size={18} aria-hidden="true" />,
  share: Capacitor.isNativePlatform() ? <Share size={18} aria-hidden="true" /> : <Download size={18} aria-hidden="true" />,
  'copy-image': <Copy size={18} aria-hidden="true" />,
  'save-frame': <ImageIcon size={18} aria-hidden="true" />,
  browser: <Globe size={18} aria-hidden="true" />,
}

/** A failed menu action says why, briefly. */
function failed(error: unknown, fallback: string): void {
  showToast({ key: 'bot-file-action', tone: 'error', message: error instanceof Error && error.message ? error.message : fallback })
}

/** Open and Share (Download on the web), for a file the card or preview reads `read` to open. */
export function openShareActions(name: string, read: ((action: 'open' | 'share') => Promise<void>) | undefined): FileAction[] {
  if (!read) return []
  const native = Capacitor.isNativePlatform()
  return [
    { id: 'open', title: 'Open', detail: native ? 'In the phone’s app for it' : 'In a new tab, or download it', run: () => read('open') },
    { id: 'share', title: native ? 'Share' : 'Download', detail: native ? 'Save it to the phone, or send it to an app' : 'Save it to this device', run: () => read('share') },
  ]
}

/** Open and Share of a file read whole (a picture), stored on the phone first (`saveBotFile.ts`). */
export function storedActions(name: string, read: () => Promise<BotFile>): (action: 'open' | 'share') => Promise<void> {
  return async (action) => {
    try {
      const stored = await storeBotFile(name, await read())
      if (action === 'open') await openBotFile(stored)
      else await shareBotFile(stored)
    } catch (error) {
      failed(error, 'This file couldn’t be read. Try again.')
    }
  }
}

/** Copies a picture to the clipboard as a PNG, where the phone lets a page do that. */
export async function copyPicture(blob: Blob): Promise<boolean> {
  if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function') return false
  try {
    let png = blob
    if (blob.type !== 'image/png') {
      const bitmap = await createImageBitmap(blob)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
      bitmap.close()
      png = await new Promise<Blob>((resolve, reject) => canvas.toBlob((made) => (made ? resolve(made) : reject(new Error('png'))), 'image/png'))
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    return true
  } catch {
    return false
  }
}

export function copyImageAction(read: () => Promise<Blob>): FileAction {
  return {
    id: 'copy-image',
    title: 'Copy image',
    run: async () => {
      let done = false
      try {
        done = await copyPicture(await read())
      } catch {
        done = false
      }
      showToast(done ? { key: 'bot-file-action', message: 'Copied the image' } : { key: 'bot-file-action', tone: 'error', message: 'This phone doesn’t let the app copy pictures. Share it instead.' })
    },
  }
}

/**
 * A preview or card that a long press (a right-click, the menu key) opens the file's menu on. It keeps its own taps
 * and presses (`OWN_TAPS_ATTRIBUTE`), so holding it never selects the message: the bubble's words still do.
 */
export function FileHold({ name, actions, className = 'bot-file-hold', rootRef, children, anchor }: {
  name: string
  actions: readonly FileAction[]
  className?: string
  rootRef?: (element: Element | null) => void
  children: ReactNode
  /** The file's place, so a later message's "Same file as above" finds it. */
  anchor?: string
}) {
  const [open, setOpen] = useState(false)
  const press = useLongPress(actions.length ? () => setOpen(true) : undefined)
  // Only presses on the preview itself: not ones in what it opened over the page (the video player, the viewer, this
  // menu), whose events reach here through React's portals.
  const hold = useMemo(() => Object.fromEntries(Object.entries(press).map(([name, handler]) => [
    name,
    (event?: SyntheticEvent) => {
      if (event && !(event.currentTarget as Node).contains(event.target as Node)) return
      ;(handler as (event?: SyntheticEvent) => void)(event)
    },
  ])) as unknown as typeof press, [press])
  const own = { [OWN_TAPS_ATTRIBUTE]: '' }
  return (
    <>
      <span ref={rootRef} className={className} data-file-anchor={anchor} aria-keyshortcuts={actions.length ? 'Shift+F10' : undefined} {...own} {...hold}>
        {children}
      </span>
      {!!actions.length && (
        <Sheet open={open} title={name} onClose={() => setOpen(false)}>
          <div className="m-options" role="menu" aria-label={`${name} actions`}>
            {actions.map((action) => (
              <button
                key={action.id}
                type="button"
                role="menuitem"
                className="m-option"
                onClick={() => {
                  setOpen(false)
                  void action.run()
                }}
              >
                <span className="m-option__leading">{ICONS[action.id]}</span>
                <span className="m-option__body">
                  <span className="m-option__title">{action.title}</span>
                  {action.detail && <span className="m-option__detail">{action.detail}</span>}
                </span>
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  )
}

// ---- Video ----

/**
 * A message's video in the picture boxes: its poster frame and length (from the file this phone sent, else made once
 * from the video and kept), a play mark, and a tap that plays it full screen with the system's controls once it is read
 * to the phone. A video too large to read into memory (`MAX_BOT_READ_BYTES`) says so on its box: a tap reads it to the
 * phone's disk first, with its progress, then it plays from there.
 */
export function BotVideo({ bots, botId, file, sent, overlay, anchor, cache, index }: {
  bots: ComputerBots
  botId: string
  file: BotChatFile
  /** What this phone knows of it, having sent it: its poster and length. */
  sent?: VideoPreview
  /** Drawn over the box (the upload's done ring as it fades). */
  overlay?: ReactNode
  anchor?: string
  /** Where its copy is kept on this phone (with `index`): one sent from here plays from there. */
  cache?: BotFilesCache
  index?: number
}) {
  const [rootRef, near] = useNearScreen()
  const info = useBotFileInfo(bots, botId, file.path, near)
  const computer = useThumbComputer(bots)
  const thumbKey = file.path && info?.size !== undefined ? botMediaKey(computer, botId, file.path, info.size, info.head) : undefined
  const stored = useMediaThumb(thumbKey)
  const poster = sent?.poster ?? stored?.src
  const durationMs = sent?.durationMs ?? stored?.durationMs
  const disk = useBotDiskFile(bots, botId, file, info, cache ? { cache, index: index ?? 0 } : undefined)
  const large = !!info && (info.tooLarge || (info.size ?? 0) > MAX_BOT_READ_BYTES)
  const reader = readerOf(bots)
  // A small video's poster is read on its own, once, one video at a time, and its bytes let go at once.
  useEffect(() => {
    if (!near || poster || !thumbKey || !reader || !file.path || large || (info?.size ?? Infinity) > VIDEO_POSTER_BYTES) return undefined
    let live = true
    const letGo = makeThumb(thumbKey, async () => {
      const read = await reader.file(botId, file.path!, undefined, undefined, VIDEO_POSTER_BYTES)
      const preview = await drawn(() => readVideoPreview(new Blob([read.bytes as BlobPart], { type: openTypeOf(file.name, read.mime) })))
      return preview && posterThumb(preview)
    }, () => live)
    return () => { live = false; letGo() }
  }, [near, poster, thumbKey, large])
  const ready = disk.load.step === 'ready' ? disk.load : undefined
  const address = ready ? shownAddress(ready) : undefined
  // Read to the phone (played, or loaded for its preview): its poster is made from there, once.
  const posterFrom = (at: string) => {
    if (thumbKey && !mediaThumb(thumbKey)?.src && !sent?.poster) makeThumb(thumbKey, async () => posterThumb(await readVideoPreviewAt(at)))
  }
  useEffect(() => { if (address && large) posterFrom(address) }, [address, large])
  const [playing, setPlaying] = useState(false)
  const loading = disk.load.step === 'reading'
  const needsLoad = large && !ready
  const open = disk.fetch ? (needsLoad ? () => void disk.fetch!() : () => setPlaying(true)) : undefined
  const failure = disk.load.step === 'failed' && disk.load.reason !== 'cancelled' && !playing ? botFileFailureLine(disk.load.reason) : undefined

  const withFile = async (use: (ready: Extract<ReplyFileLoad, { step: 'ready' }>) => Promise<void>) => {
    const end = disk.load.step === 'ready' ? disk.load : await disk.fetch?.()
    if (end?.step === 'ready') await use(end).catch((error: unknown) => failed(error, 'This video couldn’t be opened on this phone.'))
    else if (end?.step === 'failed' && end.reason !== 'cancelled') failed(undefined, botFileFailureLine(end.reason))
  }
  const native = Capacitor.isNativePlatform()
  const actions: FileAction[] = disk.fetch ? [
    { id: 'open', title: 'Open', detail: native ? 'In the phone’s app for it' : 'In a new tab', run: () => withFile((at) => openDiskFile(file.name, at)) },
    { id: 'share', title: native ? 'Share' : 'Download', detail: native ? 'Save it to the phone, or send it to an app' : 'Save it to this device', run: () => withFile((at) => shareReplyFile(file.name, at)) },
    {
      id: 'save-frame',
      title: 'Save frame',
      detail: 'The frame its preview shows, as a picture',
      run: () => withFile(async (at) => {
        const frame = await videoFrame(shownAddress(at) ?? '')
        if (!frame) throw new Error('This video’s frame couldn’t be read on this phone.')
        const base = file.name.replace(/\.[^.]+$/, '') || 'video'
        await shareBotFile(await storeBotFile(`${base} frame.png`, { mime: 'image/png', bytes: new Uint8Array(await frame.arrayBuffer()) }))
      }),
    },
  ] : []

  return (
    <FileHold name={file.name} actions={actions} className="bot-media-slot" rootRef={rootRef} anchor={anchor}>
      <BotMediaTile
        kind="video"
        name={file.name}
        {...(poster ? { src: poster } : {})}
        {...(durationMs !== undefined ? { durationMs } : {})}
        {...(open ? { onOpen: open } : {})}
        {...(loading && !playing ? { busy: { ...(disk.load.step === 'reading' ? { percent: downloadPercent(disk.load.received, disk.load.size) } : {}) } } : {})}
      />
      {needsLoad && !loading && !failure && (
        <span className="bot-media__load" aria-hidden="true">Load preview{info?.size ? ` · ${fileSizeText(info.size)}` : ''}</span>
      )}
      {overlay}
      {disk.fetch && !loading && (
        <button type="button" className="bot-media__share" aria-label={`${native ? 'Share' : 'Download'} ${file.name}`} onClick={() => void actions[1]!.run()}>
          {native ? <Share size={15} aria-hidden /> : <Download size={15} aria-hidden />}
        </button>
      )}
      {failure && <span className="bot-file-error" role="alert">{failure}</span>}
      {playing && (
        <VideoViewer
          name={file.name}
          load={disk.load}
          from="the computer"
          start={() => void disk.fetch?.()}
          stop={disk.stop}
          failureLine={botFileFailureLine}
          onClose={() => setPlaying(false)}
          onReady={posterFrom}
        />
      )}
    </FileHold>
  )
}

// ---- A file's card ----

/** A name cut in its middle when it is too long, so what it starts with and its type both show. */
function FileName({ name }: { name: string }) {
  const end = name.lastIndexOf('.')
  const at = end > 0 && name.length - end <= 6 ? Math.max(1, end - 3) : name.length
  return <span className="bot-file-card__name"><span>{name.slice(0, at)}</span>{name.slice(at)}</span>
}

/** How a file starts, in small type: a table's first rows, else its heading and first lines. */
function StartWords({ id, start }: { id: string; start: FileStart }) {
  const lines = start.text.split('\n')
  if (start.text.includes('\t')) {
    return (
      <span id={id} className="bot-file-card__words is-table">
        {lines.map((line, row) => <span key={row}>{line.split('\t').map((cell, column) => <span key={column}>{cell}</span>)}</span>)}
      </span>
    )
  }
  return (
    <span id={id} className={`bot-file-card__words${start.code ? ' is-code' : ''}`}>
      {start.title && <strong>{start.title}</strong>}
      {lines.map((line, at) => <span key={at}>{line}</span>)}
    </span>
  )
}

/** What every file's card has: its face, then its type's icon, its name and a line about it. */
function CardBody({ name, meta, children }: { name: string; meta?: string; children?: ReactNode }) {
  return (
    <>
      <span className="bot-file-card__face">{children}</span>
      <span className="bot-file-card__foot">
        <HugeiconsIcon icon={attachmentIconOf(name)} size={17} strokeWidth={1.6} aria-hidden />
        <span className="bot-file-card__text"><FileName name={name} /><span className="bot-file-card__meta">{meta}</span></span>
      </span>
    </>
  )
}

const TypeIcon = ({ name }: { name: string }) => <HugeiconsIcon icon={attachmentIconOf(name)} size={28} strokeWidth={1.5} aria-hidden />

interface CardFile { botId: string; file: BotChatFile; anchor?: string; cache?: BotFilesCache; index?: number }

/**
 * One file of a message as a small card, the same for every kind: how it starts (its first words, a PDF's first page, a
 * sound's player), its name and its size. A tap shows it in the app, or opens it with the phone's app for it; a long
 * press has the rest. Without a computer that gives it (`bots`), its name alone.
 */
export function BotFileCard({ bots, ...card }: CardFile & { bots?: ComputerBots }) {
  const reader = card.file.path ? readerOf(bots) : undefined
  if (!reader) return <span className="bot-file-card"><CardBody name={card.file.name}><TypeIcon name={card.file.name} /></CardBody></span>
  return botFileKind(card.file) === 'audio' ? <SoundCard bots={reader} {...card} /> : <OpenCard bots={reader} {...card} />
}

function OpenCard({ bots, botId, file, anchor, cache, index }: CardFile & { bots: Reader }) {
  const [rootRef, near] = useNearScreen()
  const info = useBotFileInfo(bots, botId, file.path, near)
  const computer = useThumbComputer(bots)
  const words = useId()
  const pdf = botFileKind(file) === 'pdf'
  // A PDF's first page, drawn once on the phone with pdf.js and kept.
  const thumbKey = pdf && file.path && info?.size !== undefined ? botMediaKey(computer, botId, file.path, info.size, info.head) : undefined
  const thumb = useMediaThumb(thumbKey)
  useEffect(() => {
    if (!near || thumb || !thumbKey || !file.path || info?.size === undefined || info.size > PDF_THUMB_BYTES) return undefined
    let live = true
    const letGo = makeThumb(thumbKey, async () => {
      const read = await bots.file(botId, file.path!, undefined, undefined, PDF_THUMB_BYTES)
      return drawn(() => pdfFirstPage(read.bytes))
    }, () => live)
    return () => { live = false; letGo() }
  }, [near, thumb, thumbKey])
  const { state, run } = useBotFileOpen(file, file.path, bots, botId, index ?? 0, cache, info)!
  const reading = state.kind === 'reading'
  const percent = reading ? downloadPercent(state.received, state.size) : undefined
  const size = info?.size !== undefined ? fileSizeText(info.size) : undefined
  const meta = reading ? (percent === undefined ? 'Downloading…' : `Downloading ${percent}%`)
    : state.kind === 'done' ? `Downloaded · ${fileSizeText(state.stored.size)}`
    : [thumb?.pages ? `${thumb.pages} ${thumb.pages === 1 ? 'page' : 'pages'}` : undefined, size].filter(Boolean).join(' · ')
  return (
    <FileHold name={file.name} actions={openShareActions(file.name, run)} className="bot-file-card" rootRef={rootRef} anchor={anchor}>
      <button type="button" className="bot-file-card__open" aria-label={`Open ${file.name}${meta ? `, ${meta}` : ''}`} aria-describedby={state.kind !== 'failed' && !thumb?.src && info?.start ? words : undefined} aria-busy={reading || undefined} onClick={() => void run('view')}>
        <CardBody name={file.name} meta={meta}>
          {state.kind === 'failed' ? <span className="bot-file-error" role="alert">{state.reason}</span>
            : thumb?.src ? <img src={thumb.src} alt="" decoding="async" draggable={false} />
            : info?.start ? <StartWords id={words} start={info.start} />
            : <TypeIcon name={file.name} />}
          {reading && <UploadMark phase={{ kind: 'sending', ...(percent !== undefined ? { percent } : {}) }} name={file.name} />}
        </CardBody>
      </button>
    </FileHold>
  )
}

/** A sound's card: Play reads it to the phone, then it plays there, with how far it is, which also moves it. */
function SoundCard({ bots, botId, file, anchor, cache, index }: CardFile & { bots: Reader }) {
  const [rootRef, near] = useNearScreen()
  const info = useBotFileInfo(bots, botId, file.path, near)
  const disk = useBotDiskFile(bots, botId, file, info, cache ? { cache, index: index ?? 0 } : undefined)
  const ready = disk.load.step === 'ready' ? disk.load : undefined
  const src = ready ? shownAddress(ready) : undefined
  const reading = disk.load.step === 'reading'
  const percent = disk.load.step === 'reading' ? downloadPercent(disk.load.received, disk.load.size) : undefined
  const failure = disk.load.step === 'failed' && disk.load.reason !== 'cancelled' ? botFileFailureLine(disk.load.reason) : undefined
  const audio = useRef<HTMLAudioElement>(null)
  const [now, setNow] = useState({ at: 0, length: 0, playing: false })
  const note = () => {
    const player = audio.current
    if (player) setNow({ at: player.currentTime, length: Number.isFinite(player.duration) ? player.duration : 0, playing: !player.paused })
  }
  // Plays on its own only right after its play button was tapped here: never because a menu action read it, or when
  // the chat opens again on a sound read before.
  const [asked, setAsked] = useState(false)
  // A read that failed ends the wish to play: a later Download that reads it doesn't play it.
  useEffect(() => { if (disk.load.step === 'failed') setAsked(false) }, [disk.load.step])
  const native = Capacitor.isNativePlatform()
  const withFile = async (use: (ready: Extract<ReplyFileLoad, { step: 'ready' }>) => Promise<void>) => {
    setAsked(false)
    const end = disk.load.step === 'ready' ? disk.load : await disk.fetch?.()
    if (end?.step === 'ready') await use(end).catch((error: unknown) => failed(error, 'This file couldn’t be opened on this phone.'))
  }
  const actions: FileAction[] = disk.fetch ? [
    { id: 'open', title: 'Open', detail: native ? 'In the phone’s app for it' : 'In a new tab', run: () => withFile((at) => openDiskFile(file.name, at)) },
    { id: 'share', title: native ? 'Share' : 'Download', detail: native ? 'Save it to the phone, or send it to an app' : 'Save it to this device', run: () => withFile((at) => shareReplyFile(file.name, at)) },
  ] : []
  const press = () => {
    if (reading) { setAsked(false); disk.stop(); return }
    if (!src) { setAsked(true); void disk.fetch?.(); return }
    if (now.playing) audio.current?.pause()
    else void audio.current?.play().catch(() => undefined)
  }
  const meta = reading ? (percent === undefined ? 'Getting it…' : `Getting it ${percent}%`) : info?.size !== undefined ? fileSizeText(info.size) : undefined
  return (
    <FileHold name={file.name} actions={actions} className="bot-file-card" rootRef={rootRef} anchor={anchor}>
      <CardBody name={file.name} meta={meta}>
        {src && (
          <audio
            ref={audio}
            src={src}
            autoPlay={asked}
            preload="metadata"
            onPlay={(event) => { setAsked(false); pauseOtherMedia(event.currentTarget); note() }}
            onPause={note}
            onTimeUpdate={note}
            onDurationChange={note}
          />
        )}
        <button type="button" className="bot-file-card__play" aria-label={`${reading ? 'Stop getting' : now.playing ? 'Pause' : 'Play'} ${file.name}`} aria-busy={reading || undefined} disabled={!disk.fetch} onClick={press}>
          {reading || now.playing ? <Pause size={18} aria-hidden /> : <Play size={18} aria-hidden />}
        </button>
        {failure ? <span className="bot-file-error" role="alert">{failure}</span> : now.length > 0 && (
          <span className="bot-file-card__place">
            <input
              type="range"
              aria-label={`Place in ${file.name}`}
              aria-valuetext={`${durationText(now.at * 1000)} of ${durationText(now.length * 1000)}`}
              min={0}
              max={now.length}
              step="any"
              value={now.at}
              style={{ '--played': `${(now.at / now.length) * 100}%` } as CSSProperties}
              onChange={(event) => { if (audio.current) { audio.current.currentTime = Number(event.target.value); note() } }}
            />
            <span aria-hidden>{durationText(now.at * 1000)} / {durationText(now.length * 1000)}</span>
          </span>
        )}
      </CardBody>
    </FileHold>
  )
}

// ---- Same file as above ----

/** Files an earlier message already shows: a small link each, which scrolls to that message. */
export function SameFileLinks({ files, onShow }: { files: ReadonlyArray<{ name: string; messageId: string }>; onShow(messageId: string): void }) {
  if (!files.length) return null
  return (
    <div className="bot-same-files">
      {files.map((file, index) => (
        <button key={`${index}:${file.name}`} type="button" className="bot-same-file" aria-label={`${file.name}: same file as above. Show it`} onClick={() => onShow(file.messageId)}>
          <HugeiconsIcon icon={attachmentIconOf(file.name)} size={13} strokeWidth={1.6} aria-hidden />
          <span className="bot-same-file__name">{file.name}</span>
          <span className="bot-same-file__note">Same file as above</span>
        </button>
      ))}
    </div>
  )
}
