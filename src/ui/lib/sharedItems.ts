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
}

interface SharePlugin {
  pending(): Promise<unknown>
  clear(options: { id: string }): Promise<void>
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
  const { id, items } = raw as { id?: unknown; items?: unknown }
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
  return kept.length ? { id, items: kept } : undefined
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

const CHUNK_BYTES = 8 * 1024 * 1024

type Fetcher = (url: string) => Promise<Pick<Response, 'ok' | 'body' | 'blob'>>

/** The URL the page reads a shared file from: the WebView's local server opens the content URI. */
function readUrl(uri: string): string {
  return Capacitor.convertFileSrc(uri)
}

/** Why a shared file could not be added: no room left to get it ready, or it could not be read at all. */
export class SharedFileError extends Error {
  constructor(readonly reason: 'space' | 'unreadable', readonly fileName: string) {
    super(reason === 'space' ? `${fileName}: not enough space to get it ready` : `${fileName}: not readable`)
    this.name = 'SharedFileError'
  }
}

export interface LoadSharedOptions {
  fetcher?: Fetcher
  /** Bytes read so far, as they come. */
  onProgress?(read: number): void
  /** Stops reading (the composer closed); the pieces read so far are let go. */
  signal?: AbortSignal
}

/**
 * A shared file as a real File, read through the WebView in 8 MB blobs (kept on disk by Chromium). Each blob is
 * checked once read back, so a file the WebView could not keep (no room on the phone) fails here, not on send.
 */
export async function loadSharedFile(item: SharedFile, options: LoadSharedOptions = {}): Promise<File> {
  const { fetcher = (url: string) => fetch(url), onProgress, signal } = options
  let response: Awaited<ReturnType<Fetcher>>
  try {
    response = await fetcher(readUrl(item.uri))
  } catch {
    // A failed fetch of a content URI the app may read is the WebView refusing to hold the whole file at once.
    throw new SharedFileError('unreadable', item.name)
  }
  if (!response.ok) throw new SharedFileError('unreadable', item.name)
  let blobs: Blob[] = []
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
          const { done, value } = await reader.read()
          if (signal?.aborted) throw new DOMException('Stopped', 'AbortError')
          if (done) break
          parts.push(value)
          held += value.byteLength
          read += value.byteLength
          onProgress?.(read)
          if (held >= CHUNK_BYTES) {
            blobs.push(new Blob(parts as BlobPart[]))
            parts = []
            held = 0
          }
        }
      } finally {
        signal?.removeEventListener('abort', stop)
      }
      if (parts.length) blobs.push(new Blob(parts as BlobPart[]))
    } else {
      blobs = [await response.blob()]
      onProgress?.(blobs[0]!.size)
    }
  } catch (error) {
    blobs = []
    if (signal?.aborted) throw error
    throw new SharedFileError('space', item.name)
  }
  const file = new File(blobs, item.name, { type: item.mimeType || '' })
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

const handoffs = new Map<string, ComposerHandoff>()

/** Hands a share's items to the composer with this draft key: taken on mount, or at once if it is open. */
export function handToComposer(draftKey: string, items: readonly SharedItem[]): void {
  const earlier = handoffs.get(draftKey)
  const text = sharedText(items)
  handoffs.set(draftKey, {
    text: earlier ? appendSharedText(earlier.text, text) : text,
    files: [...(earlier?.files ?? []), ...items.filter((item): item is SharedFile => item.kind === 'file')]
  })
  globalThis.dispatchEvent?.(new CustomEvent(COMPOSER_SHARE_EVENT, { detail: draftKey }))
}

/** The items handed to this composer, once. */
export function takeHandoff(draftKey: string | undefined): ComposerHandoff | undefined {
  if (!draftKey) return undefined
  const handoff = handoffs.get(draftKey)
  handoffs.delete(draftKey)
  return handoff
}

/** Draft keys of the composers a share can go to, as ThreadComposer and BotChat name them. */
export function threadDraftKey(nodeId: string, threadId: string): string {
  return `${nodeId}.${threadId}`
}
export function botDraftKey(botId: string): string {
  return `bot:${botId}`
}
