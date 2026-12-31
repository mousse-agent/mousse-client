// Files a reply hands over (Mousse's `files_attach`), fetched to the phone and opened there. In the app a file is
// written to the app's cache a piece at a time as it comes from the computer (@capacitor/filesystem), so even a large
// .apk is never held whole in memory, then opened with the app the system picks for its type (MousseFilesPlugin: an
// .apk in the package installer, a video in the player), or offered with the share sheet. On the web it is gathered
// into a Blob and downloaded. Each file keeps one state for the app's life, by a key its caller makes.
import { useEffect, useState } from 'react'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { NetError } from '../../net/errors'
import type { HandedFilePiece, HandedFileRef } from '../../connection/handedFiles'
import { shareText } from './messageShare'
import { adoptMediaFile, cachedMedia, dropMedia, keepMedia, mediaCachePath, onMediaDropped } from './mediaCache'

/** Why a file could not be fetched. */
export type ReplyFileFailure = 'offline' | 'busy' | 'no_answer' | 'gone' | 'refused' | 'denied' | 'changed' | 'update' | 'too_large' | 'unreadable' | 'cancelled'

export type ReplyFileLoad =
  | { step: 'idle' }
  | { step: 'reading'; received: number; size: number }
  | { step: 'ready'; size: number; mimeType: string; uri?: string; url?: string }
  | { step: 'failed'; reason: ReplyFileFailure }

export const REPLY_FILE_IDLE: ReplyFileLoad = { step: 'idle' }
/** The app's cache folder for fetched files. */
export const REPLY_FILES_CACHE = 'reply-files'

/** Reads the file into `sink`, piece by piece (`ComputerSession.handedFile`). */
export type ReplyFileReader = (sink: (piece: HandedFilePiece) => Promise<void> | void, signal: AbortSignal) => Promise<{ size: number; mimeType: string }>

const REASON_OF_CODE: Readonly<Record<string, ReplyFileFailure>> = {
  peer_offline: 'offline',
  route_unreachable: 'offline',
  authority_offline: 'offline',
  computer_offline: 'offline',
  computer_connecting: 'offline',
  rate_limited: 'busy',
  budget_exhausted: 'busy',
  deadline_exceeded: 'no_answer',
  computer_slow: 'no_answer',
  file_not_found: 'gone',
  file_unavailable: 'gone',
  thread_not_found: 'gone',
  not_found: 'gone',
  file_refused: 'refused',
  forbidden: 'denied',
  path_protected: 'denied',
  file_changed: 'changed',
  unknown_method: 'update',
  method_not_found: 'update',
  method_not_available: 'update',
  computer_outdated: 'update',
  upgrade_required: 'update',
  unsupported_version: 'update',
  file_too_large: 'too_large',
  cancelled: 'cancelled',
}

/** Why a fetch failed, from its error's code (never its words). */
export function replyFileFailure(error: unknown): ReplyFileFailure {
  const code = error instanceof NetError ? error.code : (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? (REASON_OF_CODE[code] ?? 'unreadable') : 'unreadable'
}

/** Whether fetching again may help. */
export function mayFetchAgain(reason: ReplyFileFailure): boolean {
  return reason === 'offline' || reason === 'busy' || reason === 'no_answer' || reason === 'changed' || reason === 'unreadable' || reason === 'cancelled'
}

/** The few words a file that could not be fetched says, for the computer named `computer`. */
export function replyFileFailureLine(reason: ReplyFileFailure, computer: string): string {
  switch (reason) {
    case 'offline':
      return `${computer} is offline`
    case 'busy':
      return `${computer} is busy`
    case 'no_answer':
      return `${computer} didn't answer`
    case 'gone':
      return `No longer on ${computer}`
    case 'refused':
      return `Get it on ${computer}`
    case 'denied':
      return `${computer} doesn't share it`
    case 'changed':
      return 'Changed while it came'
    case 'update':
      return `Update Mousse on ${computer}`
    case 'too_large':
      return `Too large: get it on ${computer}`
    case 'cancelled':
      return 'Stopped'
    case 'unreadable':
      return 'Couldn’t be read'
  }
}

const MIME_OF_EXTENSION: Readonly<Record<string, string>> = {
  apk: 'application/vnd.android.package-archive',
  pdf: 'application/pdf',
  zip: 'application/zip',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  txt: 'text/plain',
  md: 'text/markdown',
  log: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/html',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** The type the system opens a file as: by its name, else what its first bytes said. */
export function openTypeOf(name: string, sniffed?: string): string {
  return MIME_OF_EXTENSION[extensionOf(name)] ?? (sniffed && sniffed !== 'application/octet-stream' ? sniffed : 'application/octet-stream')
}

/** A file name safe to save under: no folders, no control characters. */
// eslint-disable-next-line no-control-regex
export const savedName = (name: string): string => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'file'

/** A size in plain words: 820 B, 12 KB, 3.4 MB. */
export function fileSizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

// ---- The store ----

const states = new Map<string, ReplyFileLoad>()
const listeners = new Set<() => void>()
const controllers = new Map<string, AbortController>()
/** Where each fetched file lives in the cache, by key, for letting it go. */
const cachedPaths = new Map<string, string>()
/** The key each file shown from the media cache (`mediaCache.ts`) is kept under there, by this store's key. */
const mediaKeys = new Map<string, string>()

// A file the media cache let go (over its limit, or cleared in Settings) is read again on its next tap.
onMediaDropped((dropped) => {
  for (const [key, media] of [...mediaKeys]) {
    if (dropped !== 'all' && !dropped.includes(media)) continue
    mediaKeys.delete(key)
    const state = states.get(key)
    if (state?.step !== 'ready') continue
    if (state.url) URL.revokeObjectURL(state.url)
    set(key, REPLY_FILE_IDLE)
  }
})

export function replyFileState(key: string): ReplyFileLoad {
  return states.get(key) ?? REPLY_FILE_IDLE
}

function set(key: string, state: ReplyFileLoad): void {
  states.set(key, state)
  for (const listener of [...listeners]) listener()
}

/** The state of the file of `key`, as it changes. */
export function useReplyFile(key: string): ReplyFileLoad {
  const [state, setState] = useState(() => replyFileState(key))
  useEffect(() => {
    const update = () => setState(replyFileState(key))
    listeners.add(update)
    update()
    return () => {
      listeners.delete(update)
    }
  }, [key])
  return state
}

/** Set once the files an earlier run of the app left in the cache are gone. */
let cleared = false

/** Lets go of the fetched files `which` names. */
async function letGoOf(which: (key: string) => boolean): Promise<void> {
  if (!cleared) {
    cleared = true
    await Filesystem.rmdir({ path: REPLY_FILES_CACHE, directory: Directory.Cache, recursive: true }).catch(() => undefined)
  }
  for (const [key, path] of [...cachedPaths]) {
    if (!which(key) || states.get(key)?.step === 'reading') continue
    cachedPaths.delete(key)
    const state = states.get(key)
    if (state?.step === 'ready') set(key, REPLY_FILE_IDLE)
    await Filesystem.rmdir({ path: path.slice(0, path.lastIndexOf('/')), directory: Directory.Cache, recursive: true }).catch(() => undefined)
  }
}

/**
 * In a browser a fetched file is held in memory behind an object URL; as in the app's cache, one is kept at a time (a
 * sent video can be 18 MB), so the others are let go and read again when tapped.
 */
function letGoOfUrls(which: (key: string) => boolean): void {
  for (const [key, state] of [...states]) {
    if (!which(key) || state.step !== 'ready' || !state.url) continue
    URL.revokeObjectURL(state.url)
    set(key, REPLY_FILE_IDLE)
  }
}

/** Lets go of the files `gone` names, and with `reading` of those still being read: what they were read from isn't shared any more. */
export function dropReplyFiles(gone: (key: string) => boolean, reading = true): void {
  if (reading) for (const [key, controller] of controllers) if (gone(key)) controller.abort()
  void letGoOf(gone)
  letGoOfUrls(gone)
}

/** How many fetches have started: in a browser only the newest one's file is kept (`fetchReplyFile`). */
let fetchesStarted = 0

/** A per-file folder name from its key: the same file always lands in the same place. */
function folderOf(key: string): string {
  let hash = 5381
  for (let index = 0; index < key.length; index++) hash = ((hash << 5) + hash + key.charCodeAt(index)) >>> 0
  return hash.toString(36)
}

/** Where a file is kept on this phone across visits and restarts (`mediaCache.ts`): its key there, and its size when known. */
export interface ReplyFileCache {
  key: string
  size?: number
}

/**
 * Fetches the file of `key` with `read`, keeping its progress; a file already fetched or being fetched is left as it
 * is. With `cache`, a file kept on this phone opens from there without reading it, and a file read whole is kept there.
 * `beside`: the keys of files that stay too, as they are used together. Answers the state it ends in.
 */
export async function fetchReplyFile(key: string, file: Pick<HandedFileRef, 'name' | 'size'>, read: ReplyFileReader, cache?: ReplyFileCache, beside: ReadonlySet<string> = new Set()): Promise<ReplyFileLoad> {
  const now = replyFileState(key)
  if (now.step === 'reading' || now.step === 'ready') return now
  const controller = new AbortController()
  controllers.set(key, controller)
  const turn = ++fetchesStarted
  set(key, { step: 'reading', received: 0, size: file.size })
  const native = Capacitor.isNativePlatform()
  const path = cache ? mediaCachePath(cache.key, file.name) : `${REPLY_FILES_CACHE}/${folderOf(key)}/${savedName(file.name)}`
  const chunks: Uint8Array[] = []
  // An .apk is large, and the cache holds one file at a time.
  const others = (other: string) => other !== key && !beside.has(other)
  try {
    if (native) await letGoOf(others)
    else letGoOfUrls(others)
    const kept = cache ? await cachedMedia(cache.key, cache.size) : undefined
    if (kept && cache) {
      mediaKeys.set(key, cache.key)
      const ready: ReplyFileLoad = { step: 'ready', size: kept.size, mimeType: openTypeOf(file.name, kept.mimeType), ...(kept.uri ? { uri: kept.uri } : { url: kept.url }) }
      set(key, ready)
      return ready
    }
    let written = 0
    const done = await read(async (piece) => {
      if (native) {
        if (piece.offset === 0) await Filesystem.writeFile({ path, data: piece.data, directory: Directory.Cache, recursive: true })
        else await Filesystem.appendFile({ path, data: piece.data, directory: Directory.Cache })
      } else {
        chunks.push(Uint8Array.from(atob(piece.data), (char) => char.charCodeAt(0)))
      }
      written += piece.bytes
      if (states.get(key)?.step === 'reading') set(key, { step: 'reading', received: written, size: piece.size })
    }, controller.signal)
    const mimeType = openTypeOf(file.name, done.mimeType)
    let ready: ReplyFileLoad
    if (native) {
      // Kept in the media cache, the file stays for the next visit; otherwise it goes when another is fetched.
      if (cache && (await adoptMediaFile(cache.key, file.name, done.size, mimeType))) mediaKeys.set(key, cache.key)
      else cachedPaths.set(key, path)
      const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache })
      ready = { step: 'ready', size: done.size, mimeType, uri }
    } else {
      // Fetches can overlap: one that ends after a newer one started is let go, to be read again when tapped; the newest
      // lets go of any other held meanwhile.
      if (turn !== fetchesStarted) {
        set(key, REPLY_FILE_IDLE)
        return REPLY_FILE_IDLE
      }
      letGoOfUrls(others)
      const blob = new Blob(chunks as BlobPart[], { type: mimeType })
      const stored = cache ? await keepMedia(cache.key, file.name, blob, mimeType) : undefined
      if (stored?.url) URL.revokeObjectURL(stored.url)
      if (stored && cache) mediaKeys.set(key, cache.key)
      ready = { step: 'ready', size: done.size, mimeType, url: URL.createObjectURL(blob) }
    }
    if (controller.signal.aborted) {
      if (ready.url) URL.revokeObjectURL(ready.url)
      cachedPaths.delete(key)
      if (cache) void dropMedia([cache.key])
      throw new NetError('cancelled')
    }
    set(key, ready)
    return ready
  } catch (error) {
    if (native) await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => undefined)
    const failed: ReplyFileLoad = { step: 'failed', reason: controller.signal.aborted ? 'cancelled' : replyFileFailure(error) }
    set(key, failed)
    return failed
  } finally {
    controllers.delete(key)
  }
}

/** Stops fetching the file of `key`, after the piece under way. */
export function stopReplyFile(key: string): void {
  controllers.get(key)?.abort()
}

/** The address the WebView shows a fetched file at (a picture in the viewer). */
export function shownAddress(state: Extract<ReplyFileLoad, { step: 'ready' }>): string | undefined {
  if (state.url) return state.url
  return state.uri ? Capacitor.convertFileSrc(state.uri) : undefined
}

interface MousseFilesPlugin {
  open(options: { uri: string; mimeType: string }): Promise<void>
  /** Android: among the phone's pictures, under another name when this one is taken. */
  savePicture(options: { uri: string; name: string; mimeType: string }): Promise<void>
}
const MousseFiles = registerPlugin<MousseFilesPlugin>('MousseFiles')

const cancelledShare = (error: unknown) => /cancel/i.test(error instanceof Error ? error.message : String(error))

/** Offers a fetched file with the system share sheet (Save to Files, send to an app). */
export async function shareReplyFile(name: string, state: Extract<ReplyFileLoad, { step: 'ready' }>): Promise<void> {
  if (state.uri) {
    try {
      await Share.share({ title: name, files: [state.uri] })
    } catch (error) {
      if (!cancelledShare(error)) throw new Error('This file couldn’t be shared on this phone.')
    }
    return
  }
  if (state.url) download(name, state.url)
}

/** Offers fetched files with the system share sheet, together with words when there are some. */
export async function shareReplyFiles(files: readonly { name: string; file: Extract<ReplyFileLoad, { step: 'ready' }> }[], text?: string): Promise<void> {
  const uris = files.flatMap(({ file }) => (file.uri ? [file.uri] : []))
  if (!uris.length) {
    for (const { name, file } of files) await shareReplyFile(name, file)
    if (text) await shareText(text)
    return
  }
  try {
    await Share.share({ ...(files.length === 1 ? { title: files[0]!.name } : {}), ...(text ? { text } : {}), files: uris })
  } catch (error) {
    if (!cancelledShare(error)) throw error
  }
}

/** Whether a picture can be saved here: an iPhone's share sheet has Save Image, and nothing else puts one in Photos. */
export const savesPictures = (): boolean => Capacitor.getPlatform() !== 'ios'

/**
 * Puts a fetched picture among the phone's own, where the gallery shows it, and answers whether it did. Where Android
 * does not take it (before version 10) the share sheet offers it instead. A browser downloads it.
 */
export async function savePicture(name: string, state: Extract<ReplyFileLoad, { step: 'ready' }>): Promise<boolean> {
  if (!state.uri) {
    if (state.url) download(name, state.url)
    return false
  }
  try {
    await MousseFiles.savePicture({ uri: state.uri, name: savedName(name), mimeType: state.mimeType })
    return true
  } catch {
    await shareReplyFile(name, state)
    return false
  }
}

function download(name: string, url: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = savedName(name)
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
}

/**
 * Opens a fetched file with the app the system picks for its type (an .apk in the package installer). Where no app
 * opens it, or the platform can't (iOS), the share sheet offers it instead.
 */
export async function openReplyFile(name: string, state: Extract<ReplyFileLoad, { step: 'ready' }>): Promise<void> {
  if (state.uri && Capacitor.getPlatform() === 'android') {
    try {
      await MousseFiles.open({ uri: state.uri, mimeType: state.mimeType })
      return
    } catch {
      // No app opens it: offered with the share sheet below.
    }
  }
  await shareReplyFile(name, state)
}

/** Forgets every file; tests start clean. */
export function resetReplyFiles(): void {
  for (const controller of controllers.values()) controller.abort()
  for (const state of states.values()) if (state.step === 'ready' && state.url) URL.revokeObjectURL(state.url)
  states.clear()
  controllers.clear()
  cachedPaths.clear()
  mediaKeys.clear()
  cleared = false
}
