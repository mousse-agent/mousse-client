import { useEffect, useState } from 'react'
import { BoundedCache } from './boundedCache'
import { withoutAttachedFiles } from '../../connection/attachedFilesMarker'
import type { SendReceipt } from '../../connection/threadFiles'
import { keepMedia, keepMediaDetails, mediaDetails } from './mediaCache'

/**
 * What this phone knows about a file it sent to a thread: its size, and for a video its length and a poster frame. The
 * computer names a sent file only in the message's `[Attached files: …]` line, by the path it kept it under, so each
 * file is found by that path, learned from the computer's answer to the send (`keepSentAttachments`). Two files of the
 * same name stay apart. Kept in memory for this run of the app, and with the file itself in the media cache
 * (`mediaCache.ts`), so a tap opens this phone's copy without reading it from the computer, also after a restart;
 * without an entry the chat shows the file by its name alone, as the desktop does for a file it has no copy of.
 */
export interface SentAttachment {
  /** Bytes. */
  size: number
  mimeType?: string
  /** A video's length. */
  durationMs?: number
  /** A video's poster frame, as a small JPEG `data:` URL. */
  poster?: string
}

/** A file as the composer sent it: its details, and the file itself to keep on this phone. */
export interface SentFile extends SentAttachment {
  original?: Blob
}

/** Where the media cache keeps the file sent to the thread `scope` that the computer kept at `path`. */
export const sentFileMediaKey = (scope: string, path: string) => `thread\n${scope}\n${path}`

/** Posters are small JPEGs; keep a few dozen. */
const byPath = new BoundedCache<string, SentAttachment>(48, 2_000_000, (_key, value) => 64 + (value.poster?.length ?? 0))

/** A message this phone sent with files and that started a run, until the thread shows it back with their paths. */
interface Expected {
  scope: string
  /** The run it started: its message in the thread carries it as `turnId`. */
  runId: string
  files: SentFile[]
}

const MAX_EXPECTED = 16
let expected: Expected[] = []
const listeners = new Set<() => void>()

const keyOf = (scope: string, path: string) => `${scope}\n${path}`

const nameOf = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1) || 'file'

/**
 * Keeps each file's details by the path the computer named for it, in the order the message carried them, and the file
 * itself in the media cache, with its details.
 */
function keepByPaths(scope: string, entries: ReadonlyArray<{ path?: string }>, files: readonly SentFile[]): boolean {
  if (entries.length !== files.length || entries.some((entry) => !entry.path)) return false
  entries.forEach((entry, index) => {
    const { original, ...details } = files[index]!
    byPath.set(keyOf(scope, entry.path!), details)
    if (!original) return
    const media = sentFileMediaKey(scope, entry.path!)
    const name = original instanceof File && original.name ? original.name : nameOf(entry.path!)
    void keepMedia(media, name, original, details.mimeType).then((kept) => {
      if (kept?.url) URL.revokeObjectURL(kept.url)
      if (kept) return keepMediaDetails(media, { ...details })
    })
  })
  return true
}

const changed = () => { for (const listener of [...listeners]) listener() }

/**
 * Remembers the files of a message sent to the thread `scope` (`<nodeId>.<threadId>`), in the order sent, by what the
 * computer answered when it took the message: a queued message's text names where each file went; a message that
 * started a run is found by that run once the thread shows it (`bindSentAttachments`). Never by a file's name.
 */
export function keepSentAttachments(scope: string, receipt: SendReceipt, files: readonly SentFile[]): void {
  if (!files.length) return
  if (receipt.content !== undefined) {
    if (keepByPaths(scope, withoutAttachedFiles(receipt.content).files, files)) changed()
    return
  }
  if (receipt.runId) expected = [...expected, { scope, runId: receipt.runId, files: [...files] }].slice(-MAX_EXPECTED)
}

interface MessageLike {
  id: string
  role: string
  turnId?: string
  files?: ReadonlyArray<{ name: string; path?: string }>
}

/** Finds the messages of the runs this phone's sends started, and keeps their files' details by the paths they name. */
export function bindSentAttachments(scope: string, messages: readonly MessageLike[]): void {
  let bound = false
  for (const send of expected.filter((entry) => entry.scope === scope)) {
    const message = messages.find((item) => item.role === 'user' && item.turnId === send.runId && item.files?.length)
    if (!message) continue
    expected = expected.filter((entry) => entry !== send)
    bound = keepByPaths(scope, message.files!, send.files) || bound
  }
  if (bound) changed()
}

/** What this phone remembers of the file it sent to the thread `scope` and the computer kept at `path`. */
export function sentAttachment(scope: string, path: string): SentAttachment | undefined {
  return byPath.get(keyOf(scope, path))
}

function isDetails(value: unknown): value is SentAttachment {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.size === 'number' && (entry.mimeType === undefined || typeof entry.mimeType === 'string')
    && (entry.durationMs === undefined || typeof entry.durationMs === 'number') && (entry.poster === undefined || typeof entry.poster === 'string')
}

/** `sentAttachment`, as it becomes known: after a restart, from the details kept with the file in the media cache. */
export function useSentAttachment(scope: string | undefined, path: string | undefined): SentAttachment | undefined {
  const read = () => (scope && path ? sentAttachment(scope, path) : undefined)
  const [found, setFound] = useState(read)
  useEffect(() => {
    let live = true
    const update = () => setFound(read())
    update()
    listeners.add(update)
    if (scope && path && !sentAttachment(scope, path)) {
      void mediaDetails(sentFileMediaKey(scope, path)).then((details) => {
        if (!live || !isDetails(details) || sentAttachment(scope, path)) return
        const { size, mimeType, durationMs, poster } = details
        byPath.set(keyOf(scope, path), { size, ...(mimeType ? { mimeType } : {}), ...(durationMs !== undefined ? { durationMs } : {}), ...(poster ? { poster } : {}) })
        changed()
      })
    }
    return () => {
      live = false
      listeners.delete(update)
    }
  }, [scope, path])
  return found
}

/** Forgets everything; tests start clean. */
export function resetSentAttachments(): void {
  byPath.clear()
  expected = []
}
