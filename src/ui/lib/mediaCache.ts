// Pictures, videos and files kept on this phone, so a file opened once, or sent from this phone, opens again without
// reading it from the computer: after leaving the thread or bot chat, and after the app restarts. Each file is kept by a
// key its caller makes from the computer and the file (its path, or its message and place in it), with its size; a
// file whose size changed on the computer is read again. In the app the bytes live in the app's cache folder
// (@capacitor/filesystem); in a browser, as Blobs in IndexedDB. What is kept (names, sizes, when each was last used,
// and small details such as a video's poster) is in IndexedDB on both. At most `MEDIA_CACHE_LIMIT` bytes: the files
// used least recently go first. Settings (Media cache) clears it. Without IndexedDB nothing is kept and every file is read
// as before.
import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'

/** About 500 MB of files at most. */
export const MEDIA_CACHE_LIMIT = 500 * 1024 * 1024
/** The app's cache folder for kept files. */
export const MEDIA_CACHE_FOLDER = 'media-cache'

const DATABASE = 'mousse-media'
const STORE = 'media'
const INDEX = 'index'
const blobKey = (key: string) => `blob\n${key}`
const detailsKey = (key: string) => `details\n${key}`

interface Entry {
  name: string
  size: number
  mimeType: string
  /** Where the file is in the app's cache folder (in the app only). */
  path?: string
  usedAt: number
}

/** A kept file, ready to show or open: at `uri` in the app, behind the object URL `url` in a browser. */
export interface CachedMedia {
  name: string
  size: number
  mimeType: string
  uri?: string
  url?: string
}

/** Small details kept beside a file, such as a sent video's poster and length. */
export type MediaDetails = Record<string, unknown>

let opening: Promise<IDBDatabase | undefined> | undefined
let loading: Promise<Map<string, Entry>> | undefined
/** Every change to the index, in order: two writes never race. */
let writes: Promise<unknown> = Promise.resolve()
let clock = 0
const droppedListeners = new Set<(keys: readonly string[] | 'all') => void>()
const changeListeners = new Set<() => void>()

function database(): Promise<IDBDatabase | undefined> {
  if (opening) return opening
  opening = new Promise((resolve) => {
    try {
      const factory = globalThis.indexedDB
      if (!factory) { resolve(undefined); return }
      const request = factory.open(DATABASE, 1)
      request.onupgradeneeded = () => { request.result.createObjectStore(STORE) }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(undefined)
      request.onblocked = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
  return opening
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return database().then((db) => new Promise<T | undefined>((resolve) => {
    if (!db) { resolve(undefined); return }
    try {
      const transaction = db.transaction(STORE, mode)
      const request = work(transaction.objectStore(STORE))
      // A write counts only once its transaction is committed; a read answers as soon as it is there.
      if (mode === 'readonly') request.onsuccess = () => resolve(request.result)
      else transaction.oncomplete = () => resolve(request.result)
      request.onerror = () => resolve(undefined)
      transaction.onabort = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  }))
}

/** Stores `value` as `key`; false when the write failed. */
async function put(value: unknown, key: string): Promise<boolean> {
  return (await run('readwrite', (store) => store.put(value, key))) !== undefined
}

const available = async () => (await database()) !== undefined

function isEntry(value: unknown): value is Entry {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.name === 'string' && typeof entry.size === 'number' && typeof entry.mimeType === 'string' && typeof entry.usedAt === 'number'
    && (entry.path === undefined || typeof entry.path === 'string')
}

/** The index, read once per run of the app. */
function index(): Promise<Map<string, Entry>> {
  loading ??= run<unknown>('readonly', (store) => store.get(INDEX)).then((stored) => {
    const entries = new Map<string, Entry>()
    if (typeof stored === 'object' && stored !== null) {
      for (const [key, value] of Object.entries(stored as Record<string, unknown>)) if (isEntry(value)) entries.set(key, value)
    }
    for (const entry of entries.values()) clock = Math.max(clock, entry.usedAt)
    return entries
  })
  return loading
}

function saveIndex(entries: Map<string, Entry>): Promise<boolean> {
  return put(Object.fromEntries(entries), INDEX)
}

/** Runs `work` after every earlier change. */
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = writes.then(work, work)
  writes = next.catch(() => undefined)
  return next
}

const native = () => Capacitor.isNativePlatform()

/** A folder name from the key: the same file always lands in the same place. */
function folderOf(key: string): string {
  let hash = 5381
  let second = 52711
  for (let index = 0; index < key.length; index++) {
    const code = key.charCodeAt(index)
    hash = ((hash << 5) + hash + code) >>> 0
    second = ((second << 5) + second + code) >>> 0
  }
  return `${hash.toString(36)}${second.toString(36)}`
}

// eslint-disable-next-line no-control-regex
const safeName = (name: string): string => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'file'

/** Where the file of `key` goes in the app's cache folder; a download can be written there piece by piece. */
export function mediaCachePath(key: string, name: string): string {
  return `${MEDIA_CACHE_FOLDER}/${folderOf(key)}/${safeName(name)}`
}

async function removeBytes(key: string, entry: Entry | undefined): Promise<void> {
  if (entry?.path) await Filesystem.deleteFile({ path: entry.path, directory: Directory.Cache }).catch(() => undefined)
  await run('readwrite', (store) => store.delete(blobKey(key)))
  await run('readwrite', (store) => store.delete(detailsKey(key)))
}

function tellDropped(keys: readonly string[] | 'all'): void {
  if (keys !== 'all' && !keys.length) return
  for (const listener of [...droppedListeners]) listener(keys)
}

function tellChanged(): void {
  for (const listener of [...changeListeners]) listener()
}

/** Picks the files used least recently to let go of until all fit the limit; `keep` stays. Takes them out of `entries`. */
function evict(entries: Map<string, Entry>, keep: string): Array<[string, Entry]> {
  let total = 0
  for (const entry of entries.values()) total += entry.size
  const dropped: Array<[string, Entry]> = []
  if (total <= MEDIA_CACHE_LIMIT) return dropped
  for (const [key, entry] of [...entries].sort((a, b) => a[1].usedAt - b[1].usedAt)) {
    if (total <= MEDIA_CACHE_LIMIT) break
    if (key === keep) continue
    entries.delete(key)
    total -= entry.size
    dropped.push([key, entry])
  }
  return dropped
}

/** Records `key` in the index. The files it pushes out go only once the index is saved; a failed save changes nothing. */
async function record(key: string, entry: Omit<Entry, 'usedAt'>): Promise<void> {
  const entries = await index()
  const before = entries.get(key)
  entries.set(key, { ...entry, usedAt: ++clock })
  const dropped = evict(entries, key)
  if (!(await saveIndex(entries))) {
    for (const [droppedKey, droppedEntry] of dropped) entries.set(droppedKey, droppedEntry)
    if (before) entries.set(key, before)
    else entries.delete(key)
    throw new Error('The media cache index was not saved.')
  }
  for (const [droppedKey, droppedEntry] of dropped) await removeBytes(droppedKey, droppedEntry)
  tellDropped(dropped.map(([droppedKey]) => droppedKey))
  tellChanged()
}

/**
 * The base64 of `blob`, made by the WebView's own reader: a JavaScript loop over the bytes held the page for about
 * 150 ms per 3 MB on an emulator, so the chat stuttered while a sent file was kept.
 */
function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'))
    reader.readAsDataURL(blob)
  })
}

/**
 * How much of a file one write hands to the app's cache folder. Each write's base64 crosses to the app as one string;
 * at this size that takes a few milliseconds, never a whole frame. A multiple of 3, so no slice's base64 is padded.
 */
export const MEDIA_WRITE_SLICE_BYTES = 3 * 128 * 1024

/** Writes `blob` to the app's cache folder a slice at a time, so a large video is never one huge string. */
async function writeBlob(path: string, blob: Blob): Promise<void> {
  const slice = MEDIA_WRITE_SLICE_BYTES
  if (!blob.size) {
    await Filesystem.writeFile({ path, data: '', directory: Directory.Cache, recursive: true })
    return
  }
  for (let start = 0; start < blob.size; start += slice) {
    const data = await base64Of(blob.slice(start, start + slice))
    if (start === 0) await Filesystem.writeFile({ path, data, directory: Directory.Cache, recursive: true })
    else await Filesystem.appendFile({ path, data, directory: Directory.Cache })
  }
}

async function shown(entry: Entry, key: string): Promise<CachedMedia | undefined> {
  const base = { name: entry.name, size: entry.size, mimeType: entry.mimeType }
  if (entry.path) {
    const found = await Filesystem.stat({ path: entry.path, directory: Directory.Cache }).catch(() => undefined)
    if (!found || Number(found.size) !== entry.size) return undefined
    const { uri } = await Filesystem.getUri({ path: entry.path, directory: Directory.Cache })
    return { ...base, uri }
  }
  const blob = await run<unknown>('readonly', (store) => store.get(blobKey(key)))
  if (!(blob instanceof Blob)) return undefined
  return { ...base, url: URL.createObjectURL(blob) }
}

/**
 * The file kept as `key`, when it is there and, when `size` is known (above 0), still that size; marked as just used.
 * A missing or changed file is let go, to be read again.
 */
export async function cachedMedia(key: string, size?: number): Promise<CachedMedia | undefined> {
  if (!(await available())) return undefined
  return serial(async () => {
    const entries = await index()
    const entry = entries.get(key)
    if (!entry) return undefined
    const found = size && size > 0 && size !== entry.size ? undefined : await shown(entry, key).catch(() => undefined)
    if (!found) {
      entries.delete(key)
      await removeBytes(key, entry)
      await saveIndex(entries)
      tellDropped([key])
      return undefined
    }
    entry.usedAt = ++clock
    await saveIndex(entries)
    return found
  })
}

/** Whether a file is kept as `key`, without reading it. */
export async function hasCachedMedia(key: string): Promise<boolean> {
  if (!(await available())) return false
  return (await index()).has(key)
}

/**
 * Keeps `data` as `key` (a file this phone sent, or one read whole from the computer). Answers the kept file, or
 * nothing when it can't be kept (no IndexedDB, larger than the whole cache, a failed write).
 */
export async function keepMedia(key: string, name: string, data: Blob, mimeType?: string): Promise<CachedMedia | undefined> {
  if (!(await available()) || data.size > MEDIA_CACHE_LIMIT) return undefined
  const type = mimeType || data.type || 'application/octet-stream'
  return serial(async () => {
    try {
      const entries = await index()
      const before = entries.get(key)
      if (before) await removeBytes(key, before)
      if (native()) {
        const path = mediaCachePath(key, name)
        await writeBlob(path, data)
        await record(key, { name, size: data.size, mimeType: type, path })
        const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache })
        return { name, size: data.size, mimeType: type, uri }
      }
      if (!(await put(data, blobKey(key)))) return undefined
      try {
        await record(key, { name, size: data.size, mimeType: type })
      } catch (error) {
        // Not in the index: the stored bytes would be out of reach of Clear.
        await run('readwrite', (store) => store.delete(blobKey(key)))
        throw error
      }
      return { name, size: data.size, mimeType: type, url: URL.createObjectURL(data) }
    } catch {
      return undefined
    }
  })
}

/** Keeps a file already written to `mediaCachePath(key, name)` in the app (a download written piece by piece). */
export async function adoptMediaFile(key: string, name: string, size: number, mimeType: string): Promise<boolean> {
  if (!(await available()) || size > MEDIA_CACHE_LIMIT) return false
  return serial(async () => {
    try {
      await record(key, { name, size, mimeType, path: mediaCachePath(key, name) })
      return true
    } catch {
      return false
    }
  })
}

/** Keeps small details beside the file of `key` (they go with it). */
export async function keepMediaDetails(key: string, details: MediaDetails): Promise<void> {
  await put(details, detailsKey(key))
}

/** The details kept beside the file of `key`, while the file is kept. */
export async function mediaDetails(key: string): Promise<MediaDetails | undefined> {
  if (!(await available()) || !(await index()).has(key)) return undefined
  const stored = await run<unknown>('readonly', (store) => store.get(detailsKey(key)))
  return typeof stored === 'object' && stored !== null ? (stored as MediaDetails) : undefined
}

/** How many bytes the kept files take. */
export async function mediaCacheBytes(): Promise<number> {
  if (!(await available())) return 0
  let total = 0
  for (const entry of (await index()).values()) total += entry.size
  return total
}

/**
 * Lets go of the files kept as `which` (a message deleted before it was sent, a computer that isn't shared any more). In line with every other write, so a copy
 * still being kept when this is asked goes too, once it is written.
 */
export async function dropMedia(which: readonly string[] | ((key: string) => boolean)): Promise<void> {
  if (!which.length || !(await available())) return
  const dropped = await serial(async () => {
    const entries = await index()
    const gone: string[] = []
    for (const key of typeof which === 'function' ? [...entries.keys()].filter(which) : which) {
      const entry = entries.get(key)
      if (!entry) continue
      entries.delete(key)
      await removeBytes(key, entry)
      gone.push(key)
    }
    if (gone.length) await saveIndex(entries)
    return gone
  })
  if (!dropped.length) return
  tellDropped(dropped)
  tellChanged()
}

/** Whether `key` names something of the computer `nodeId`: its second line does, alone or before a thread. */
export const mediaOf = (nodeId: string) => (key: string): boolean => key.split('\n', 2)[1]?.split('.', 1)[0] === nodeId

/** The same of a computer that shares only `kept` of its threads: whether `key` names something of another one. */
export const mediaNotIn = (nodeId: string, kept: ReadonlySet<string>) => (key: string): boolean =>
  mediaOf(nodeId)(key) && !kept.has(key.split('\n', 2)[1]!.slice(nodeId.length + 1))

/** Lets go of every kept file. */
export async function clearMediaCache(): Promise<void> {
  if (!(await available())) return
  await serial(async () => {
    const entries = await index()
    for (const [key, entry] of [...entries]) {
      entries.delete(key)
      await removeBytes(key, entry)
    }
    // The whole store and folder go too, so bytes a crash left without an index entry are reclaimed.
    if (native()) await Filesystem.rmdir({ path: MEDIA_CACHE_FOLDER, directory: Directory.Cache, recursive: true }).catch(() => undefined)
    await run('readwrite', (store) => store.clear())
    await saveIndex(entries)
  })
  tellDropped('all')
  tellChanged()
}

/** Hears which files were let go (`'all'` when the cache was cleared), so a file shown from it is read again. */
export function onMediaDropped(listener: (keys: readonly string[] | 'all') => void): () => void {
  droppedListeners.add(listener)
  return () => { droppedListeners.delete(listener) }
}

/** Hears every file kept or cleared (Settings shows the size). */
export function onMediaCacheChange(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => { changeListeners.delete(listener) }
}

/** Forgets what this run of the app read (as a restart does); tests start clean. What is stored stays. */
export function resetMediaCacheMemory(): void {
  opening = undefined
  loading = undefined
  writes = Promise.resolve()
  clock = 0
}
