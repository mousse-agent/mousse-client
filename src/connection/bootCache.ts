// A tiny synchronous cache read on the first frame, before IndexedDB opens, so Home can paint the
// last known computers and recent threads at once. Backed by localStorage; silently does nothing
// where storage is missing or full.

import { accessOf, type Access } from '../net/accessByPerson'

export const BOOT_CACHE_KEY = 'mousse.bootCache.v1'
/** Hard cap on the stored JSON, in UTF-16 code units (about the localStorage cost in bytes / 2). */
export const BOOT_CACHE_MAX_BYTES = 64 * 1024 - 1

export interface BootComputer {
  nodeId: string
  name: string
  online?: boolean
  /** What its owner gave this phone when it last said. */
  access?: Access
}

export interface BootThread {
  id: string
  title: string
  updatedAt: number
  projectId?: string
  pinned?: boolean
}

export interface BootCache {
  version: 1
  savedAt: number
  computers: BootComputer[]
  /** Recent threads by computer nodeId, newest first. */
  threads: Record<string, BootThread[]>
}

export interface BootStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultStorage(): BootStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

const MAX_THREADS_PER_COMPUTER = 40
const MAX_TITLE = 120

function emptyCache(): BootCache {
  return { version: 1, savedAt: 0, computers: [], threads: {} }
}

export function readBootCache(storage: BootStorage | undefined = defaultStorage()): BootCache {
  if (!storage) return emptyCache()
  try {
    const raw = storage.getItem(BOOT_CACHE_KEY)
    if (!raw) return emptyCache()
    const parsed = JSON.parse(raw) as Partial<BootCache>
    if (parsed?.version !== 1 || !Array.isArray(parsed.computers)) return emptyCache()
    return {
      version: 1,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
      computers: parsed.computers.filter((c) => c && typeof c.nodeId === 'string' && typeof c.name === 'string').map((c) => ({ ...c, access: accessOf(c.access) })),
      threads: parsed.threads && typeof parsed.threads === 'object' ? parsed.threads : {},
    }
  } catch {
    return emptyCache()
  }
}

function compactThreads(threads: BootThread[]): BootThread[] {
  return [...threads]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_THREADS_PER_COMPUTER)
    .map((t) => ({
      id: t.id,
      title: t.title.length > MAX_TITLE ? `${t.title.slice(0, MAX_TITLE - 1)}…` : t.title,
      updatedAt: t.updatedAt,
      ...(t.projectId ? { projectId: t.projectId } : {}),
      ...(t.pinned ? { pinned: true } : {}),
    }))
}

/** Serializes the cache, dropping the oldest threads until it fits the cap. */
export function encodeBootCache(cache: BootCache, maxBytes = BOOT_CACHE_MAX_BYTES): string {
  const threads: Record<string, BootThread[]> = {}
  for (const [nodeId, list] of Object.entries(cache.threads)) threads[nodeId] = compactThreads(list)
  const next: BootCache = { ...cache, threads }
  let text = JSON.stringify(next)
  while (text.length > maxBytes) {
    // Trim the computer with the most threads by one.
    let longest: string | undefined
    for (const [nodeId, list] of Object.entries(threads)) {
      if (list.length && (!longest || list.length > threads[longest].length)) longest = nodeId
    }
    if (!longest) {
      next.computers = next.computers.slice(0, Math.max(0, next.computers.length - 1))
      if (!next.computers.length) return JSON.stringify({ ...emptyCache(), savedAt: cache.savedAt })
    } else {
      threads[longest] = threads[longest].slice(0, -1)
    }
    text = JSON.stringify(next)
  }
  return text
}

export function writeBootCache(cache: Omit<BootCache, 'version' | 'savedAt'> & { savedAt?: number }, storage: BootStorage | undefined = defaultStorage()): void {
  if (!storage) return
  const full: BootCache = { version: 1, savedAt: cache.savedAt ?? Date.now(), computers: cache.computers, threads: cache.threads }
  try {
    storage.setItem(BOOT_CACHE_KEY, encodeBootCache(full))
  } catch {
    // Storage full or blocked: the boot cache is only a speed-up.
  }
}

export function updateBootCache(change: (cache: BootCache) => BootCache, storage: BootStorage | undefined = defaultStorage()): BootCache {
  const next = change(readBootCache(storage))
  writeBootCache(next, storage)
  return next
}

export function clearBootCache(storage: BootStorage | undefined = defaultStorage()): void {
  try { storage?.removeItem(BOOT_CACHE_KEY) } catch { /* ignore */ }
}
