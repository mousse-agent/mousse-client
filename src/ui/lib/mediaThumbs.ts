// Small pictures the chat makes once from a file and keeps across app runs: a video's poster frame and length, a PDF's
// first page and page count. Kept in the WebView's storage, by a key that names the file (its bot, its place and its
// size, so a file written again at the same place with another size gets a new one), within a small budget: the least
// recently shown go first. The files themselves are never kept here.
import { useEffect, useSyncExternalStore } from 'react'

export interface MediaThumb {
  /** A small JPEG or WebP, as a data: URL. */
  src?: string
  /** A video's length. */
  durationMs?: number
  /** A PDF's page count. */
  pages?: number
}

const STORAGE_KEY = 'mousse.mediaThumbs.v1'
/** At most this many thumbnails and this many characters of them (about 1.5 MB of storage). */
export const MEDIA_THUMB_LIMITS = { entries: 120, chars: 1_500_000 } as const

let entries: Map<string, MediaThumb> | undefined
let chars = 0
const listeners = new Set<() => void>()

const sizeOf = (key: string, thumb: MediaThumb) => key.length + (thumb.src?.length ?? 0) + 24

function storage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

function load(): Map<string, MediaThumb> {
  if (entries) return entries
  entries = new Map()
  chars = 0
  try {
    const raw = storage()?.getItem(STORAGE_KEY)
    const list = raw ? (JSON.parse(raw) as unknown) : undefined
    if (Array.isArray(list)) {
      for (const item of list) {
        if (!Array.isArray(item) || typeof item[0] !== 'string' || typeof item[1] !== 'object' || !item[1]) continue
        const value = item[1] as Record<string, unknown>
        const thumb: MediaThumb = {
          ...(typeof value.src === 'string' && /^data:image\/(?:jpeg|webp|png);base64,/.test(value.src) ? { src: value.src } : {}),
          ...(typeof value.durationMs === 'number' && value.durationMs > 0 ? { durationMs: value.durationMs } : {}),
          ...(typeof value.pages === 'number' && value.pages > 0 ? { pages: Math.floor(value.pages) } : {}),
        }
        entries.set(item[0], thumb)
        chars += sizeOf(item[0], thumb)
      }
    }
  } catch {
    // A broken store starts empty.
  }
  return entries
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
function save(): void {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try {
      storage()?.setItem(STORAGE_KEY, JSON.stringify([...load()]))
    } catch {
      // Storage full: what is in memory still shows this run.
    }
  }, 300)
}

/**
 * The key of a bot file's thumbnail: its computer (two computers may have a bot and a file of the same names), its
 * bot, its place in the bot's files folder, its size and its first page's hash.
 */
export const botMediaKey = (computer: string, botId: string, path: string, size: number | undefined, head?: string): string =>
  `bot\n${computer}\n${botId}\n${path}\n${size ?? '?'}${head ? `\n${head}` : ''}`

export function mediaThumb(key: string): MediaThumb | undefined {
  return load().get(key)
}

/** Keeps a thumbnail, letting go of the least recently shown ones over the budget. */
export function keepMediaThumb(key: string, thumb: MediaThumb): void {
  const map = load()
  const before = map.get(key)
  if (before) {
    chars -= sizeOf(key, before)
    map.delete(key)
  }
  map.set(key, thumb)
  chars += sizeOf(key, thumb)
  for (const oldest of [...map.keys()]) {
    if (map.size <= MEDIA_THUMB_LIMITS.entries && chars <= MEDIA_THUMB_LIMITS.chars) break
    if (oldest === key) continue
    chars -= sizeOf(oldest, map.get(oldest)!)
    map.delete(oldest)
  }
  save()
  for (const listener of [...listeners]) listener()
}

/** Marks a thumbnail as just shown, so the budget lets it go last. */
function touchMediaThumb(key: string): void {
  const map = load()
  const thumb = map.get(key)
  if (!thumb) return
  map.delete(key)
  map.set(key, thumb)
  save()
}

/** The thumbnail of `key` as it changes; undefined until one is made. Showing it keeps it longest. */
export function useMediaThumb(key: string | undefined): MediaThumb | undefined {
  useEffect(() => { if (key) touchMediaThumb(key) }, [key])
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => (key ? load().get(key) : undefined),
  )
}

/** About how many bytes the kept thumbnails take (Settings counts them with the media cache). */
export function mediaThumbBytes(): number {
  load()
  return chars
}

/** Forgets every thumbnail, in memory and stored; tests start clean. */
export function resetMediaThumbs(): void {
  clearTimeout(saveTimer)
  entries = undefined
  chars = 0
  try {
    storage()?.removeItem(STORAGE_KEY)
  } catch {
    // Nothing kept.
  }
}

/** Lets go of the thumbnails `which` names. */
export function dropMediaThumbs(which: (key: string) => boolean): void {
  const map = load()
  for (const [key, thumb] of [...map]) {
    if (!which(key)) continue
    chars -= sizeOf(key, thumb)
    map.delete(key)
  }
  save()
  for (const listener of [...listeners]) listener()
}

let generation = 0
/** Changes on each Clear: a thumbnail made from a read started before it is not kept. */
export const mediaThumbGeneration = (): number => generation

/** Clear media cache in Settings: every thumbnail goes, and previews on screen show theirs gone. */
export function clearMediaThumbs(): void {
  generation += 1
  resetMediaThumbs()
  for (const listener of [...listeners]) listener()
}
