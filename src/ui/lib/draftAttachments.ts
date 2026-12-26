import type { PendingImage } from './images'
import { pendingFile, type PendingFile } from './pendingFiles'
import { draftKeepsWords, dropDraftOrigin, ensureDraftOrigin, handoverOf } from './composerPrefs'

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
/** `saveId`: which save with a computer put it (`saveDraftAttachments`), so that save takes back only its own. */
interface StoredDraft { images: PendingImage[]; files: StoredFile[]; saveId?: string }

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

/** Whether a file picked into a message box is kept with its draft (`DRAFT_FILE_MAX_BYTES`). */
export function keptWithDraft(entry: { file: Blob }): boolean {
  return entry.file.size <= DRAFT_FILE_MAX_BYTES
}

/**
 * Keeps the draft's attachments, or forgets them when there are none. `origin`: the computer a bot's draft is written
 * for, saved beside them (`ensureDraftOrigin`): first, and nothing is put when it can't be; then again once they are,
 * as a check meanwhile may have found nothing kept. When that fails, or the phone changed hands meanwhile (`handoverOf`)
 * and they are the last person's, this save takes back what it put, unless a newer save replaced it. A take-back that
 * fails itself leaves them saved without the computer, so a later handover that names no bot of theirs misses them.
 */
export async function saveDraftAttachments(key: string, attachments: DraftAttachments, origin?: string): Promise<void> {
  const handover = handoverOf(key)
  const files = attachments.files.filter(keptWithDraft)
  if (!attachments.images.length && !files.length) {
    await run('readwrite', (store) => store.delete(key))
    return
  }
  const value: StoredDraft = {
    // The thumbnail is rebuilt from the data on load.
    images: attachments.images.map(({ preview: _preview, ...image }) => ({ ...image, preview: '' })),
    files: files.map((entry) => ({ id: entry.id, name: entry.name, file: entry.file })),
  }
  if (!origin) {
    await run('readwrite', (store) => store.put(value, key))
    return
  }
  if (!ensureDraftOrigin(key, origin)) return
  value.saveId = `${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}`
  if (!await saved(key, value)) {
    await forgetDraftOrigin(key)
    return
  }
  if (handoverOf(key) !== handover || !ensureDraftOrigin(key, origin)) await takeBack(key, value.saveId)
}

/** Deletes the draft's attachments if they are still the ones the save `saveId` put. */
function takeBack(key: string, saveId: string): Promise<void> {
  return database().then((db) => new Promise<void>((resolve) => {
    if (!db) { resolve(); return }
    try {
      const transaction = db.transaction(STORE, 'readwrite')
      const store = transaction.objectStore(STORE)
      const kept = store.get(key)
      kept.onsuccess = () => { if ((kept.result as StoredDraft | undefined)?.saveId === saveId) store.delete(key) }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => resolve()
      transaction.onabort = () => resolve()
    } catch {
      resolve()
    }
  }))
}

/** Puts the draft's attachments: true once their transaction went through, false when it failed or there is no store. */
function saved(key: string, value: StoredDraft): Promise<boolean> {
  return database().then((db) => new Promise<boolean>((resolve) => {
    if (!db) { resolve(false); return }
    try {
      const transaction = db.transaction(STORE, 'readwrite')
      transaction.objectStore(STORE).put(value, key)
      transaction.oncomplete = () => resolve(true)
      transaction.onerror = () => resolve(false)
      transaction.onabort = () => resolve(false)
    } catch {
      resolve(false)
    }
  }))
}

/** How long `forgetDraftOrigin` waits for the store before it takes the draft to keep attachments. */
const ORIGIN_CHECK_WAIT_MS = 1000

/**
 * Whether attachments are saved for this draft, by its key alone. False only when the store says it has none for it.
 * Undefined when it can't say now: it is missing (it may come back with them), failed, is blocked, or is slow.
 */
async function attachmentsKept(key: string, waitMs: number): Promise<boolean | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(resolve, waitMs, undefined) })
  const count = await Promise.race([run('readonly', (store) => store.count(key)), late])
  clearTimeout(timer)
  return count === undefined ? undefined : count > 0
}

/**
 * Forgets the computer saved beside a draft once the draft keeps nothing: no words, words on their way, quotes, skill,
 * nor attachments, as the store confirms; one that can't say keeps it. The only way it goes, besides a handover. Any
 * caller may run it, any number of times: a save that lands meanwhile saves the computer again after it.
 */
export async function forgetDraftOrigin(key: string, waitMs = ORIGIN_CHECK_WAIT_MS): Promise<void> {
  if (draftKeepsWords(key)) return
  if (await attachmentsKept(key, waitMs) === false && !draftKeepsWords(key)) dropDraftOrigin(key)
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
