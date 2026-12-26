// Hands a file read from a bot's files folder to the phone. In the app (Android, iOS) it is written to the app's
// cache with @capacitor/filesystem. A tap shows it in the app where it can be (lib/openedFile.ts), else opens it with
// the app the phone picks for its type (an .apk in the package installer, through MousseFilesPlugin); where no app
// opens it, or on iOS, the share sheet offers it instead. Sharing stays available on its own (`shareBotFile`). On the web the file is held behind an object URL and
// opened in a new tab, so the chat stays put; shared, it goes to the browser's share sheet or downloads. A file read
// once, or sent from this phone, is kept in the media cache (`mediaCache.ts`) by its computer, bot and message, so it
// opens again without reading it from the computer, also after leaving the chat or a restart.
import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import type { BotFile } from '../../connection/bots'
import { openReplyFile, openTypeOf, savedName as safeName, shareReplyFile } from '../lib/replyFiles'
import { showFileHere } from '../lib/openedFile'
import { cachedMedia, dropMedia, keepMedia, onMediaDropped, type CachedMedia } from '../lib/mediaCache'

/** A bot file on the phone: in the app's cache (`uri`) or, on the web, in memory (`url`). */
export interface StoredBotFile {
  name: string
  size: number
  mimeType: string
  uri?: string
  url?: string
}

/** The cache folder the app writes bot files to; one file is kept at a time. */
export const BOT_FILES_CACHE = 'bot-files'

/** A file name safe to save under: no folders, no control characters. */
export const savedName = safeName

/** The one file kept now: an .apk is large, so the one before it goes when another is stored. */
let kept: StoredBotFile | undefined
const keptListeners = new Set<() => void>()

function setKept(next: StoredBotFile | undefined): void {
  kept = next
  for (const listener of [...keptListeners]) listener()
}

/** Hears each change of the kept file, so a chip whose file went stops saying it is downloaded. */
export function onBotFileKeptChange(listener: () => void): () => void {
  keptListeners.add(listener)
  return () => { keptListeners.delete(listener) }
}

async function clearCache(): Promise<void> {
  try {
    await Filesystem.rmdir({ path: BOT_FILES_CACHE, directory: Directory.Cache, recursive: true })
  } catch {
    // Nothing there yet.
  }
}

/** Writes `file` to the phone under `name` and keeps it until the next file is stored. */
export async function storeBotFile(name: string, file: BotFile): Promise<StoredBotFile> {
  const fileName = savedName(name)
  const mimeType = openTypeOf(fileName, file.mime)
  const size = file.bytes.length
  const before = kept
  setKept(undefined)
  if (Capacitor.isNativePlatform()) {
    // The file before is let go only now: the app it went to may have read it until then.
    await clearCache()
    const path = `${BOT_FILES_CACHE}/${crypto.randomUUID()}/${fileName}`
    const written = await Filesystem.writeFile({ path, data: base64Of(file.bytes), directory: Directory.Cache, recursive: true })
    setKept({ name: fileName, size, mimeType, uri: written.uri })
  } else {
    if (before?.url) URL.revokeObjectURL(before.url)
    setKept({ name: fileName, size, mimeType, url: URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: mimeType })) })
  }
  return kept!
}

/** Whether `stored` is still on the phone (no other file was stored since). */
export const isBotFileKept = (stored: StoredBotFile | undefined): stored is StoredBotFile => stored !== undefined && stored === kept

const ready = (stored: StoredBotFile) => ({ step: 'ready' as const, size: stored.size, mimeType: stored.mimeType, uri: stored.uri, url: stored.url })

/** Opens a stored file with the phone's app for its type; the share sheet where none opens it. */
export async function openBotFile(stored: StoredBotFile): Promise<void> {
  // On the web a file the browser shows without running anything opens in a new tab, so the chat stays where it is.
  // Anything else (HTML, SVG, XML) downloads: from this page's blob URL it would run in the app's origin.
  if (!stored.uri && stored.url) {
    if (opensInTab(stored.mimeType)) openInNewTab(stored.url)
    else await shareReplyFile(stored.name, ready(stored))
    return
  }
  await openReplyFile(stored.name, ready(stored))
}

/** Shows a stored file in the app where it can be, else opens it as `openBotFile` does. */
export async function viewBotFile(stored: StoredBotFile): Promise<void> {
  if (!showFileHere(stored.name, ready(stored))) await openBotFile(stored)
}

/** Types a browser tab shows without running script: never HTML, SVG or XML. */
const TAB_TYPES = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv', 'text/markdown', 'application/json',
  'video/mp4', 'video/webm', 'video/quicktime', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg',
])
/** Exact types only: a made-up one such as `audio/x+xml` could still be shown as a document. */
export const opensInTab = (mimeType: string): boolean => TAB_TYPES.has(mimeType)

function openInNewTab(url: string): void {
  const link = document.createElement('a')
  link.href = url
  link.target = '_blank'
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
}

/** Offers a stored file with the share sheet (Save to Files, send to an app); a download on the web without one. */
export async function shareBotFile(stored: StoredBotFile): Promise<void> {
  if (!stored.uri && stored.url && typeof File === 'function' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
    const blob = await fetch(stored.url).then((response) => response.blob()).catch(() => undefined)
    const shared = blob && new File([blob], stored.name, { type: stored.mimeType })
    if (shared && navigator.canShare({ files: [shared] })) {
      try {
        await navigator.share({ files: [shared], title: stored.name })
        return
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
        // Sharing failed for another reason: fall back to a download.
      }
    }
  }
  await shareReplyFile(stored.name, ready(stored))
}

function base64Of(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(binary)
}

/** Where the media cache keeps file `index` of the message this phone sent to `botId` on computer `nodeId` with `clientRequestId`. */
export const botSentMediaKey = (nodeId: string, botId: string, clientRequestId: string, index: number) =>
  `bot-sent\n${nodeId}\n${botId}\n${clientRequestId}\n${index}`

/** Where the media cache keeps file `index` (at `path` in the files folder) of message `messageId` of `botId` on `nodeId`. */
export const botFileMediaKey = (nodeId: string, botId: string, messageId: string, index: number, path: string) =>
  `bot\n${nodeId}\n${botId}\n${messageId}\n${index}\n${path}`

/** On the web, the one object URL each cached bot file is shown through; the one before it goes when it is read again. */
const cachedUrls = new Map<string, string>()

function holdUrl(key: string, url: string | undefined): void {
  const before = cachedUrls.get(key)
  if (before && before !== url) URL.revokeObjectURL(before)
  if (url) cachedUrls.set(key, url)
  else cachedUrls.delete(key)
}

onMediaDropped((keys) => {
  for (const key of keys === 'all' ? [...cachedUrls.keys()] : keys) holdUrl(key, undefined)
})

function storedOf(key: string, name: string, kept: CachedMedia): StoredBotFile {
  if (!kept.uri) holdUrl(key, kept.url)
  return { name: savedName(name), size: kept.size, mimeType: openTypeOf(savedName(name), kept.mimeType), ...(kept.uri ? { uri: kept.uri } : { url: kept.url }) }
}

/** The bot file kept on this phone under the first of `keys` that has one. */
export async function cachedBotFile(name: string, keys: readonly string[]): Promise<StoredBotFile | undefined> {
  for (const key of keys) {
    const kept = await cachedMedia(key)
    if (kept) return storedOf(key, name, kept)
  }
  return undefined
}

/** Keeps a file read from a bot's files folder in the media cache; nothing when it can't be kept there. */
export async function keepBotFile(key: string, name: string, file: BotFile): Promise<StoredBotFile | undefined> {
  // The blob gets the type a tab is opened for, so a name that says text can't carry HTML into the app's origin.
  const mimeType = openTypeOf(savedName(name), file.mime)
  const kept = await keepMedia(key, savedName(name), new Blob([file.bytes as BlobPart], { type: mimeType }), mimeType)
  return kept && storedOf(key, name, kept)
}

/** The copies of sent files still being written into the media cache, by message (`sentScope`). */
const sentWrites = new Map<string, Array<Promise<unknown>>>()
const sentScope = (nodeId: string, botId: string, clientRequestId: string) => `${nodeId}\n${botId}\n${clientRequestId}`

/** Keeps the files of a message this phone sends to a bot, so a tap on them later opens this copy. */
export function keepSentBotFiles(nodeId: string, botId: string, clientRequestId: string, files: readonly File[]): void {
  const scope = sentScope(nodeId, botId, clientRequestId)
  const writes: Array<Promise<unknown>> = files.map((file, index) =>
    keepMedia(botSentMediaKey(nodeId, botId, clientRequestId, index), savedName(file.name || 'file'), file, file.type || undefined)
      .then((kept) => { if (kept?.url) URL.revokeObjectURL(kept.url) }, () => undefined))
  sentWrites.set(scope, [...(sentWrites.get(scope) ?? []), ...writes])
  void Promise.all(writes).then(() => {
    const now = sentWrites.get(scope)?.filter((write) => !writes.includes(write))
    if (now?.length) sentWrites.set(scope, now)
    else sentWrites.delete(scope)
  })
}

/**
 * Lets go of the copies kept of a message's `count` files when it is deleted before it was sent: after any copy still
 * being written, so none is left behind.
 */
export async function forgetSentBotFiles(nodeId: string, botId: string, clientRequestId: string, count: number): Promise<void> {
  const scope = sentScope(nodeId, botId, clientRequestId)
  const writes = sentWrites.get(scope) ?? []
  sentWrites.delete(scope)
  await Promise.all(writes)
  const total = Math.max(count, writes.length)
  await dropMedia(Array.from({ length: total }, (_, index) => botSentMediaKey(nodeId, botId, clientRequestId, index)))
}

/** Forgets the kept file; tests start clean. */
export function resetBotFiles(): void {
  sentWrites.clear()
  if (kept?.url) URL.revokeObjectURL(kept.url)
  for (const url of cachedUrls.values()) URL.revokeObjectURL(url)
  cachedUrls.clear()
  kept = undefined
  keptListeners.clear()
}
