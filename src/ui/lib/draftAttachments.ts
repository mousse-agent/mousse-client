import type { PendingImage } from './images'
import { pendingFile, type PendingFile } from './pendingFiles'

/**
 * The images and files waiting in a composer, kept per draft (the same key as the text draft) so they are still there
 * when the app comes back from the background, or the page reloads. Pictures are too large for localStorage, so they
 * go to IndexedDB, which also keeps a file as it is. Where IndexedDB is missing (some tests, a locked-down WebView) the
 * composer works as before and keeps them only while it is open.
 */
export interface DraftAttachments {
  images: PendingImage[]
  files: PendingFile[]
}

interface StoredFile { id: string; name: string; file: Blob }
interface StoredDraft { images: PendingImage[]; files: StoredFile[] }

const DATABASE = 'mousse-drafts'
const STORE = 'attachments'

let opening: Promise<IDBDatabase | undefined> | undefined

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
      const request = work(db.transaction(STORE, mode).objectStore(STORE))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  }))
}

function isImage(value: unknown): value is PendingImage {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.id === 'string' && typeof entry.name === 'string' && typeof entry.mimeType === 'string' && typeof entry.data === 'string'
}

function isStoredFile(value: unknown): value is StoredFile {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.id === 'string' && typeof entry.name === 'string' && entry.file instanceof Blob
}

/** The attachments kept for this draft; none when nothing was kept or the store is unavailable. */
export async function loadDraftAttachments(key: string): Promise<DraftAttachments> {
  const stored = await run<unknown>('readonly', (store) => store.get(key))
  if (typeof stored !== 'object' || stored === null) return { images: [], files: [] }
  const draft = stored as Partial<StoredDraft>
  const images = (Array.isArray(draft.images) ? draft.images : []).filter(isImage)
    // The thumbnail is the picture itself.
    .map((image) => ({ ...image, preview: `data:${image.mimeType};base64,${image.data}` }))
  const files = (Array.isArray(draft.files) ? draft.files : []).filter(isStoredFile).map((entry) => {
    const file = entry.file instanceof File ? entry.file : new File([entry.file], entry.name, { type: entry.file.type })
    return { ...pendingFile(file), id: entry.id, name: entry.name }
  })
  return { images, files }
}

/**
 * A file larger than this is not kept with the draft: IndexedDB keeps a copy of a file's bytes in the app's storage,
 * so a 2 GB video would take 2 GB more space and hold up its send while it is written. It stays in the composer while
 * the composer is open, and is sent from where it is on the phone.
 */
export const DRAFT_FILE_MAX_BYTES = 32 * 1024 * 1024

/** Keeps the draft's attachments, or forgets them when there are none. */
export async function saveDraftAttachments(key: string, attachments: DraftAttachments): Promise<void> {
  const files = attachments.files.filter((entry) => entry.file.size <= DRAFT_FILE_MAX_BYTES)
  if (!attachments.images.length && !files.length) {
    await run('readwrite', (store) => store.delete(key))
    return
  }
  const value: StoredDraft = {
    // The thumbnail is rebuilt from the data on load.
    images: attachments.images.map(({ preview: _preview, ...image }) => ({ ...image, preview: '' })),
    files: files.map((entry) => ({ id: entry.id, name: entry.name, file: entry.file })),
  }
  await run('readwrite', (store) => store.put(value, key))
}

/** How long `keepsDraftAttachments` waits for the store before it says it can't tell. */
export const DRAFT_STORE_WAIT_MS = 1000

/**
 * Whether any draft `matches` names keeps attachments. False only when the store says it holds none of them. Undefined
 * when it can't say now: missing (it may come back with them), blocked, failed, or not answering within `waitMs`.
 * Combining with the bot-draft-origin branch: its per-key `attachmentsKept` (`count(key)`) takes this timeout and rule.
 */
export async function keepsDraftAttachments(matches: (key: string) => boolean, waitMs = DRAFT_STORE_WAIT_MS): Promise<boolean | undefined> {
  // Not opened while missing, so a store that comes back is read.
  try {
    if (!globalThis.indexedDB) return undefined
  } catch {
    return undefined
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(resolve, waitMs, undefined) })
  const keys = await Promise.race([run('readonly', (store) => store.getAllKeys()), late])
  clearTimeout(timer)
  return keys ? keys.some((key) => typeof key === 'string' && matches(key)) : undefined
}

/**
 * Forgets the attachments of every draft `matches` names, in one transaction: a message box that reads or saves its
 * attachments meanwhile does so before it or after it, never between finding a draft and dropping it.
 */
export async function dropDraftAttachments(matches: (key: string) => boolean): Promise<void> {
  const db = await database()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const transaction = db.transaction(STORE, 'readwrite')
      const store = transaction.objectStore(STORE)
      const keys = store.getAllKeys()
      keys.onsuccess = () => { for (const key of keys.result) if (typeof key === 'string' && matches(key)) store.delete(key) }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => resolve()
      transaction.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}
