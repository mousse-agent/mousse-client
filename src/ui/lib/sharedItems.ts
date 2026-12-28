/**
 * What another app shared to Mousse from its share sheet (Android only): text, and files as content URIs, read by
 * `MousseSharePlugin`. The person picks a thread or bot chat (ShareTarget.tsx); the items go to that chat's composer
 * through a small in-memory hand-off keyed by the composer's draft key, and the composer adds the files through its
 * normal add path.
 *
 * A shared file's bytes are read by the page through the WebView's local server, never copied natively. A big video
 * read with `Response.blob()` fails in the WebView, so the stream is gathered into 8 MB blobs instead: Chromium keeps
 * them on disk, so the page's memory does not grow by the file's size, and the File they make is read piece by piece
 * when it is sent (stagedFiles.ts).
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export type SharedText = { kind: 'text'; text: string }
export type SharedFile = { kind: 'file'; uri: string; name: string; mimeType: string; size: number }
export type SharedItem = SharedText | SharedFile

export interface PendingShare {
  id: string
  items: SharedItem[]
  /** The direct-share shortcut it came through: an opaque id, looked up in the phone's own list (shareShortcuts.ts). */
  shortcutId?: string
  /**
   * The handovers Android had been told of (`shareHandedOver`) as it took this share, before reading it: told of one
   * more since, the share was the last person's.
   */
  generation?: number
}

/** A direct-share shortcut as the native side publishes it: an opaque id, a name and a PNG icon (base64). */
export interface NativeShortcut {
  id: string
  label: string
  icon?: string
}

interface SharePlugin {
  pending(): Promise<unknown>
  clear(options: { id: string }): Promise<void>
  handedOver(): Promise<{ generation?: unknown }>
  setShortcuts(options: { shortcuts: NativeShortcut[] }): Promise<void>
  addListener(event: 'shareReceived', listener: (share: unknown) => void): Promise<PluginListenerHandle>
}

let plugin: SharePlugin | undefined
function sharePlugin(): SharePlugin | undefined {
  if (Capacitor.getPlatform() !== 'android') return undefined
  plugin ??= registerPlugin<SharePlugin>('MousseShare')
  return plugin
}

/** The plugin's answer as a share, or undefined when nothing (usable) was shared. */
export function parseShare(raw: unknown): PendingShare | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { id, items, shortcutId, generation } = raw as { id?: unknown; items?: unknown; shortcutId?: unknown; generation?: unknown }
  if (typeof id !== 'string' || !id || !Array.isArray(items)) return undefined
  const kept = items.flatMap((item): SharedItem[] => {
    if (!item || typeof item !== 'object') return []
    const entry = item as Record<string, unknown>
    if (entry.kind === 'text' && typeof entry.text === 'string' && entry.text.trim()) return [{ kind: 'text', text: entry.text.trim() }]
    // Only another app's content URI: a file URI (or anything else) could name the app's own private files, which the
    // page would read with the app's rights (the native side drops those too).
    if (entry.kind === 'file' && typeof entry.uri === 'string' && /^content:\/\//i.test(entry.uri)) {
      return [{
        kind: 'file',
        uri: entry.uri,
        name: typeof entry.name === 'string' && entry.name ? entry.name : 'file',
        mimeType: typeof entry.mimeType === 'string' ? entry.mimeType : '',
        size: typeof entry.size === 'number' && Number.isFinite(entry.size) ? entry.size : -1
      }]
    }
    return []
  })
  if (!kept.length) return undefined
  return {
    id,
    items: kept,
    ...(typeof shortcutId === 'string' && /^s[0-9a-f]{16}$/.test(shortcutId) ? { shortcutId } : {}),
    ...(typeof generation === 'number' && Number.isInteger(generation) && generation >= 0 ? { generation } : {})
  }
}

/**
 * Puts these shortcuts in the share sheet, replacing the ones there before (none drops them all). False when they were
 * not put there: Android refused (it limits how often), or an older native build; true off Android, where there are none.
 */
export async function publishShareShortcuts(shortcuts: NativeShortcut[]): Promise<boolean> {
  const native = sharePlugin()
  if (!native) return true
  try {
    await native.setShortcuts({ shortcuts })
    return true
  } catch {
    return false
  }
}

/** The share that opened or reached the app and is not done with yet. */
export async function pendingShare(): Promise<PendingShare | undefined> {
  const native = sharePlugin()
  if (!native) return undefined
  try {
    return parseShare(await native.pending())
  } catch {
    return undefined
  }
}

/** Calls back with each share that reaches the app while it runs. */
export function onShareReceived(listener: (share: PendingShare) => void): () => void {
  const native = sharePlugin()
  if (!native) return () => undefined
  const handle = native.addListener('shareReceived', (raw) => {
    const share = parseShare(raw)
    if (share) listener(share)
  })
  return () => { void handle.then((listening) => listening.remove(), () => undefined) }
}

/** Forgets a share: it was handed to a composer, or cancelled. */
export async function clearShare(id: string): Promise<void> {
  try {
    await sharePlugin()?.clear({ id })
  } catch {
    // Nothing kept natively to forget.
  }
}

/**
 * Tells Android a computer's phone changed hands: it lets go of every share it took before, read or still being read,
 * and stamps later ones anew. Its count of handovers now; `unsupported` off Android (nothing is shared there) or from
 * an Android side without it; undefined when the call failed, so nothing is known.
 */
export async function shareHandedOver(): Promise<number | 'unsupported' | undefined> {
  const native = sharePlugin()
  if (!native) return 'unsupported'
  try {
    const { generation } = await native.handedOver()
    return typeof generation === 'number' && Number.isInteger(generation) && generation >= 0 ? generation : undefined
  } catch (error) {
    return (error as { code?: unknown } | undefined)?.code === 'UNIMPLEMENTED' ? 'unsupported' : undefined
  }
}

/** The picker's subtitle: how many items, or the first line of a shared text alone. */
export function shareSubtitle(share: PendingShare): string {
  const [only] = share.items
  if (share.items.length === 1 && only?.kind === 'text') return only.text.split('\n').find((line) => line.trim())?.trim() ?? ''
  return share.items.length === 1 ? '1 item' : `${share.items.length} items`
}

/** The shared texts together, as they go into the composer's box. */
export function sharedText(items: readonly SharedItem[]): string {
  return items.flatMap((item) => (item.kind === 'text' ? [item.text] : [])).join('\n\n')
}

/** Adds shared words after what the box already holds, on their own paragraph. */
export function appendSharedText(current: string, shared: string): string {
  if (!shared) return current
  const before = current.replace(/\s+$/, '')
  return before ? `${before}\n\n${shared}` : shared
}

/** Adds `text` in the place of `last` while that still stands in the box as it was added, else after what the box holds. */
export function withAddedText(current: string, text: string, last?: string): string {
  const start = last ? current.lastIndexOf(last) : -1
  const end = start + (last?.length ?? 0)
  // Words written right against it make it the person's own text.
  if (start >= 0 && (start === 0 || current[start - 1] === '\n') && (end === current.length || current[end] === '\n')) {
    return current.slice(0, start) + text + current.slice(end)
  }
  return current.trim() ? `${current}\n\n${text}` : text
}

const CHUNK_BYTES = 8 * 1024 * 1024

type Fetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<Pick<Response, 'ok' | 'body' | 'blob'> & { headers?: Pick<Headers, 'get'> }>

const CONTENT_PREFIX = '/_capacitor_content_/'
/** Encoded dots, slashes and backslashes, and raw backslashes: ways to smuggle a path segment past the checks. */
// What the WebView's URL parser takes as a dot segment ('.', '..', or either with its dots percent-encoded), or a
// backslash, which it reads as a slash in an https URL. Encoded slashes and backslashes (%2F, %5C) are not path
// separators to it, and other apps' URIs carry them (Google Photos, documents), so they are allowed.
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i
const SMUGGLED = /\\/

/**
 * The URL the page reads a shared file from: the WebView's local server opens the content URI. The WebView normalises
 * `..` before Capacitor routes the request, so a crafted URI could climb out of `/_capacitor_content_/` into the
 * app's own files (`/_capacitor_file_/…`). The URL is used only when its path is exactly the URI's own, under the
 * content prefix; anything else is not read. Undefined when it is refused.
 */
export function sharedReadUrl(uri: string, convert: (uri: string) => string = (value) => Capacitor.convertFileSrc(value)): string | undefined {
  if (!/^content:\/\//i.test(uri) || SMUGGLED.test(uri)) return undefined
  const rest = uri.slice('content://'.length).split(/[?#]/, 1)[0]!
  const segments = rest.split('/')
  if (!segments[0] || segments.some((segment) => DOT_SEGMENT.test(segment))) return undefined
  let url: URL
  const converted = convert(uri)
  try {
    url = new URL(converted)
  } catch {
    return undefined
  }
  if (SMUGGLED.test(converted) || !url.pathname.startsWith(CONTENT_PREFIX) || url.pathname !== CONTENT_PREFIX + rest) return undefined
  return converted
}

/** Why a shared file could not be added: no room left to get it ready, or it could not be read at all. */
export class SharedFileError extends Error {
  /** `limit`: it passed the byte budget it was read with (`read` bytes by then), and the read stopped there. */
  constructor(readonly reason: 'space' | 'unreadable' | 'limit', readonly fileName: string, readonly read = 0) {
    super(reason === 'space' ? `${fileName}: not enough space to get it ready` : reason === 'limit' ? `${fileName}: over the limit` : `${fileName}: not readable`)
    this.name = 'SharedFileError'
  }
}

export interface LoadSharedOptions {
  fetcher?: Fetcher
  /** Bytes read so far, as they come. */
  onProgress?(read: number): void
  /** Stops reading (the composer closed); the pieces read so far are let go. */
  signal?: AbortSignal
  /** The most bytes it may be: the read stops once past this, letting go of what it read (a file of unknown size). */
  maxBytes?: number
  /** Tests: the content URI to local-server URL conversion (Capacitor's on the phone). */
  convert?(uri: string): string
}

/**
 * A shared file as a real File, read through the WebView in 8 MB blobs (kept on disk by Chromium). Each blob is
 * checked once read back, so a file the WebView could not keep (no room on the phone) fails here, not on send.
 */
export async function loadSharedFile(item: SharedFile, options: LoadSharedOptions = {}): Promise<File> {
  const { fetcher = (url: string, init?: { signal?: AbortSignal }) => fetch(url, init), onProgress, signal, convert, maxBytes } = options
  if (maxBytes !== undefined && item.size > maxBytes) throw new SharedFileError('limit', item.name, item.size)
  const stopped = () => new DOMException('Stopped', 'AbortError')
  const url = sharedReadUrl(item.uri, convert)
  if (!url) throw new SharedFileError('unreadable', item.name)
  if (signal?.aborted) throw stopped()
  let response: Awaited<ReturnType<Fetcher>>
  try {
    response = await fetcher(url, signal ? { signal } : undefined)
  } catch (error) {
    if (signal?.aborted) throw stopped()
    void error
    throw new SharedFileError('unreadable', item.name)
  }
  if (!response.ok) throw new SharedFileError('unreadable', item.name)
  let blobs: Blob[] = []
  // The first bytes, to tell a picture's type when nothing else does.
  let head: Uint8Array | undefined
  try {
    if (response.body) {
      const reader = response.body.getReader()
      const stop = () => { void reader.cancel().catch(() => undefined) }
      signal?.addEventListener('abort', stop, { once: true })
      let parts: Uint8Array[] = []
      let held = 0
      let read = 0
      try {
        for (;;) {
          if (signal?.aborted) throw stopped()
          const { done, value } = await reader.read()
          if (signal?.aborted) throw stopped()
          if (done) break
          read += value.byteLength
          // Gathered across pieces: the first may be only a few bytes.
          if (!head || head.length < 16) {
            const more = value.subarray(0, 16 - (head?.length ?? 0))
            const joined = new Uint8Array((head?.length ?? 0) + more.length)
            if (head) joined.set(head)
            joined.set(more, head?.length ?? 0)
            head = joined
          }
          if (maxBytes !== undefined && read > maxBytes) {
            parts = []
            blobs = []
            throw new SharedFileError('limit', item.name, read)
          }
          parts.push(value)
          held += value.byteLength
          onProgress?.(read)
          if (held >= CHUNK_BYTES) {
            blobs.push(new Blob(parts as BlobPart[]))
            parts = []
            held = 0
          }
        }
      } catch (error) {
        // Any early exit lets go of the stream, so the WebView stops reading.
        stop()
        throw error
      } finally {
        signal?.removeEventListener('abort', stop)
      }
      if (parts.length) blobs.push(new Blob(parts as BlobPart[]))
    } else {
      const whole = response.blob()
      blobs = [await (signal
        ? Promise.race([whole, new Promise<never>((_, reject) => {
          if (signal.aborted) reject(stopped())
          signal.addEventListener('abort', () => reject(stopped()), { once: true })
        })])
        : whole)]
      onProgress?.(blobs[0]!.size)
      if (maxBytes !== undefined && blobs[0]!.size > maxBytes) {
        const size = blobs[0]!.size
        blobs = []
        throw new SharedFileError('limit', item.name, size)
      }
    }
  } catch (error) {
    blobs = []
    if (signal?.aborted) throw stopped()
    if (error instanceof SharedFileError) throw error
    throw new SharedFileError('space', item.name)
  }
  try {
    const first = blobs[0]
    if (!head && first && typeof first.arrayBuffer === 'function') head = new Uint8Array(await first.slice(0, 16).arrayBuffer())
  } catch {
    head = undefined
  }
  const type = exactType(item, response.headers?.get('content-type'), blobs[0]?.type, head)
  if (type === undefined) { blobs = []; throw new SharedFileError('unreadable', item.name) }
  const file = new File(blobs, item.name, { type })
  // A short file, or a piece the WebView could not keep on disk, means it ran out of room.
  if (item.size >= 0 && file.size !== item.size) throw new SharedFileError('space', item.name)
  try {
    for (const blob of blobs) {
      const last = blob.size ? blob.slice(blob.size - 1) : undefined
      if (last && typeof last.arrayBuffer === 'function') await last.arrayBuffer()
    }
  } catch {
    throw new SharedFileError('space', item.name)
  }
  return file
}

const PICTURE_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp' }

/** A picture's type told by its name's extension, if it has one we know. */
export function typeByName(name: string): string | undefined {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]
  return ext ? PICTURE_TYPES[ext] : undefined
}

/**
 * A type that says what the file is: `kind/sub`, with no wildcard. Empty, `*\/*`, `image/*` and
 * `application/octet-stream` say nothing exact, so a file is never refused on them before it is read.
 */
export function specificType(value?: string | null): string | undefined {
  const type = value?.split(';')[0]?.trim().toLowerCase()
  return type && /^[a-z]+\/[a-z0-9.+-]+$/.test(type) && type !== 'application/octet-stream' ? type : undefined
}

/** A picture's type told by its first bytes: PNG, JPEG, GIF, WebP, HEIC/HEIF, AVIF and BMP. */
export function sniffPicture(head?: Uint8Array): string | undefined {
  if (!head || head.length < 4) return undefined
  const at = (offset: number, ...bytes: number[]) => bytes.every((byte, i) => head[offset + i] === byte)
  const text = (offset: number, length: number) => String.fromCharCode(...head.subarray(offset, offset + length))
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (text(0, 6) === 'GIF87a' || text(0, 6) === 'GIF89a') return 'image/gif'
  if (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') return 'image/webp'
  if (text(0, 2) === 'BM' && head.length >= 14) return 'image/bmp'
  if (text(4, 4) === 'ftyp') {
    const brand = text(8, 4)
    if (['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'].includes(brand)) return 'image/heic'
    if (['mif1', 'msf1', 'heif'].includes(brand)) return 'image/heif'
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
  }
  return undefined
}

/**
 * A shared file's real type, once read. An exact type from the share stands. Otherwise (none, generic or only a kind
 * like `image/*`) it comes from the read: the server's header, then the name, then the first bytes. Undefined: a file
 * shared as a picture whose type can't be told, so it can't be sent as one; '' a file of unknown type.
 */
export function exactType(item: SharedFile, header?: string | null, blobType?: string, head?: Uint8Array): string | undefined {
  const given = specificType(item.mimeType)
  if (given) return given
  const wildcard = item.mimeType.trim().toLowerCase().match(/^([a-z]+)\/\*$/)?.[1]
  const found = [specificType(header), specificType(blobType), typeByName(item.name), sniffPicture(head)]
    .find((type) => type && (!wildcard || type.startsWith(`${wildcard}/`)))
  if (found) return found
  return wildcard === 'image' ? undefined : ''
}

/** How far a shared file is read, as "Getting it ready…" with a percentage when its size is known. */
export function readyingText(read: number, size: number): string {
  if (size <= 0) return 'Getting it ready…'
  return `Getting it ready… ${Math.min(99, Math.floor((read / size) * 100))}%`
}

/** The composer's note for shared files that could not be added, in plain words. */
export function sharedLoadNote(failed: ReadonlyArray<{ name: string; reason: 'space' | 'unreadable' }>): string {
  if (!failed.length) return ''
  const one = failed.length === 1
  const what = one ? `${failed[0]!.name} couldn’t be added:` : `${failed.length} shared files couldn’t be added:`
  if (failed.some((entry) => entry.reason === 'space')) {
    return `${what} your phone is short of space to get ${one ? 'it' : 'them'} ready. Free some space, or attach ${one ? 'it' : 'them'} from Files.`
  }
  return `${what} Mousse couldn’t read ${one ? 'it' : 'them'}. Share ${one ? 'it' : 'them'} again, or attach ${one ? 'it' : 'them'} from Files.`
}

/** What a composer takes from a share. */
export interface ComposerHandoff {
  text: string
  files: SharedFile[]
}

/** Asks the mounted composer with this draft key (`detail`) to take its hand-off now. */
export const COMPOSER_SHARE_EVENT = 'mousse:composer-share'

/** A hand-off nobody takes is dropped after this long. */
export const HANDOFF_TTL_MS = 2 * 60_000

type Handoff = ComposerHandoff & { at: number; timer?: ReturnType<typeof setTimeout>; handover: () => number; since: number }
const handoffs = new Map<string, Handoff>()

/** Whether the chat's computer changed hands since the hand-off: its items were the last person's then. */
const handedOver = (entry: Handoff) => entry.handover() !== entry.since

/**
 * Hands a share's items to the composer with this draft key: taken on mount, or at once if it is open. It waits for
 * that composer (a saved thread may still be connecting) until `HANDOFF_TTL_MS`; then `onExpired` runs (one calm
 * toast) and it is dropped. `handover`: the handover count of that composer's computer (`handoverOf` its draft key),
 * always given; once it moves, the items were the last person's and nobody takes them.
 */
export function handToComposer(draftKey: string, items: readonly SharedItem[], handover: () => number, onExpired?: () => void): void {
  dropExpired()
  const found = handoffs.get(draftKey)
  if (found?.timer) clearTimeout(found.timer)
  const earlier = found && !handedOver(found) ? found : undefined
  const text = sharedText(items)
  const entry: Handoff = {
    text: earlier ? appendSharedText(earlier.text, text) : text,
    files: [...(earlier?.files ?? []), ...items.filter((item): item is SharedFile => item.kind === 'file')],
    at: Date.now(),
    handover,
    since: handover()
  }
  entry.timer = setTimeout(() => {
    if (handoffs.get(draftKey) !== entry) return
    handoffs.delete(draftKey)
    if (!handedOver(entry)) onExpired?.()
  }, HANDOFF_TTL_MS)
  handoffs.set(draftKey, entry)
  globalThis.dispatchEvent?.(new CustomEvent(COMPOSER_SHARE_EVENT, { detail: draftKey }))
}

function dropExpired(now = Date.now()): void {
  for (const [key, entry] of handoffs) {
    if (now - entry.at < HANDOFF_TTL_MS) continue
    if (entry.timer) clearTimeout(entry.timer)
    handoffs.delete(key)
  }
}

/** The items handed to this composer, once; none once they are over two minutes old, or its computer changed hands. */
export function takeHandoff(draftKey: string | undefined): ComposerHandoff | undefined {
  if (!draftKey) return undefined
  dropExpired()
  const handoff = handoffs.get(draftKey)
  if (!handoff) return undefined
  handoffs.delete(draftKey)
  if (handoff.timer) clearTimeout(handoff.timer)
  if (handedOver(handoff)) return undefined
  return { text: handoff.text, files: handoff.files }
}

/** Draft keys of the composers a share can go to, as ThreadComposer and BotChat name them. */
export function threadDraftKey(nodeId: string, threadId: string): string {
  return `${nodeId}.${threadId}`
}
export function botDraftKey(botId: string): string {
  return `bot:${botId}`
}
