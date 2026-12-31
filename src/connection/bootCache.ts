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
  /** What it runs (`Computer.platform`), so its icon is right from the first frame. */
  platform?: string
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
      computers: parsed.computers.filter((c) => c && typeof c.nodeId === 'string' && typeof c.name === 'string').map(({ platform, ...c }) => ({ ...c, access: accessOf(c.access), ...(typeof platform === 'string' ? { platform } : {}) })),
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

/**
 * Whose the phone was (`isMe`) on each computer forgotten here while something of its message boxes stays saved, so
 * pairing it again after a restart still sees a phone handed to somebody else (`sameAccess`). Only that. No count
 * bounds it, as dropping one would bring back the last person's words: it goes at a start once nothing of that
 * computer is saved, with the next hello that says whose the phone is, and with the account.
 */
export const FORGOTTEN_IS_ME_KEY = 'mousse.forgottenIsMe.v1'

/** What is kept, oldest first; nothing when it can't be read. */
export function readForgottenIsMe(storage: BootStorage | undefined = defaultStorage()): Map<string, boolean> {
  const kept = new Map<string, boolean>()
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(FORGOTTEN_IS_ME_KEY) ?? '[]')
    if (Array.isArray(parsed)) for (const row of parsed) if (Array.isArray(row) && typeof row[0] === 'string' && typeof row[1] === 'boolean') kept.set(row[0], row[1])
  } catch {
    // Unreadable: as if nothing was kept.
  }
  return kept
}

/** Keeps `isMe` for `nodeId`, or forgets it when undefined. */
export function keepForgottenIsMe(nodeId: string, isMe: boolean | undefined, storage: BootStorage | undefined = defaultStorage()): void {
  const kept = readForgottenIsMe(storage)
  if (isMe === undefined && !kept.has(nodeId)) return
  kept.delete(nodeId)
  if (isMe !== undefined) kept.set(nodeId, isMe)
  try {
    if (kept.size) storage?.setItem(FORGOTTEN_IS_ME_KEY, JSON.stringify([...kept]))
    else storage?.removeItem(FORGOTTEN_IS_ME_KEY)
  } catch {
    // Storage full or blocked: a pairing after a restart is then taken as a first one.
  }
}

export function clearForgottenIsMe(storage: BootStorage | undefined = defaultStorage()): void {
  try { storage?.removeItem(FORGOTTEN_IS_ME_KEY) } catch { /* ignore */ }
}
