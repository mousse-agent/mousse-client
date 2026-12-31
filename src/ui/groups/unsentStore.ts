// What was written here and is not in its channel yet, as the phone keeps it for after the app was closed: each message
// with its files as they go up, sealed like the saved Groups, in the webview's IndexedDB. It goes once the message arrived
// or its writer removed it. One the phone can't keep goes on in memory. What is kept belongs to one sign-in: signing out,
// or anybody else signing in, deletes it.
import { Capacitor } from '@capacitor/core'
import { groupsKey, sealed, unsealed } from '../../connection/groupsCache'
import { blobBytes } from '../../net/engine/stagedFiles'
import type { GroupChange } from './groupChanges'
import type { Unsent } from './groupOutbox'
import { keptUpload, readied, type Upload } from './groupUploads'
import type { PrivateSending } from './privateStore'

/** `sha256`: all of its bytes are kept. */
type KeptFile = Pick<Upload, 'name' | 'type' | 'size' | 'sha256' | 'located'>
type Kept = Omit<Unsent, 'files' | 'state' | 'out' | 'found'> & { failed?: true; files?: KeptFile[] }
/** A private message, by the box it was written in. */
type KeptPrivate = { slot: string; sending: PrivateSending }
/** What was done with a message that stands in a channel. */
type KeptChange = { change: GroupChange }

const DATABASE = 'mousse-groups-unsent'
const STORE = 'kept'
/** How much of a file is sealed at a time. */
const PIECE = 1024 * 1024
// The keys are readable: `source`, `profileId` and message ID, and for the bytes of a file its place in the message and theirs in it.
const keyOf = (...parts: (string | number)[]) => parts.join('\n')

let opening: Promise<IDBDatabase> | undefined
function database(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE) }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  opening.catch(() => { opening = undefined })
  return opening
}
/** One transaction. What it wrote is on the disk, not only on its way there, once this settles. */
async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const transaction = (await database()).transaction(STORE, mode, { durability: 'strict' })
  return new Promise((resolve, reject) => {
    const request = work(transaction.objectStore(STORE))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onerror = transaction.onabort = () => reject(transaction.error)
  })
}
const put = async (key: string, bytes: Uint8Array<ArrayBuffer>) => {
  const secret = await sealed(await groupsKey(), bytes)
  await run('readwrite', store => store.put(secret, key))
}
const drop = (gone: (key: string) => boolean) => run('readwrite', store => {
  const keys = store.getAllKeys()
  keys.onsuccess = () => { for (const key of keys.result) if (gone(String(key))) store.delete(key) }
  return keys
})

// One thing after the other, so what is said of a message last is what stays.
let last: Promise<unknown> = Promise.resolve()
function step<T>(work: () => Promise<T>): Promise<T> {
  const done = last.then(work)
  last = done.catch(() => undefined)
  return done
}
const failed = (what: string) => (reason: unknown) => { console.warn(`[groups] ${what}: ${(reason as Error | null)?.name ?? 'unknown'}`) }

/** Where the phone keeps them at all: only in the app, whose secure storage has the key. */
const keeps = () => Capacitor.isNativePlatform() && !!globalThis.indexedDB && !!globalThis.crypto?.subtle

/** The sign-in whose messages are kept now, and each of them as it stands. */
let now: { whose: string; messages: Map<string, Unsent> } | undefined

const isText = (value: unknown): value is string => typeof value === 'string'
const areTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText)
function read(text: string): Kept | KeptPrivate | KeptChange | undefined {
  const saved = JSON.parse(text) as Kept | KeptPrivate | KeptChange
  if ('change' in saved) {
    const { kind, input, from, box, order, state } = saved.change
    return [input.groupId, input.channelId, input.messageId, input.opId, box, state, from.memberId, from.group, from.channel].every(isText) && Number.isFinite(order) && Number.isFinite(input.createdAt)
      && (kind === 'edit' ? isText(input.seen) && isText(input.text) && areTexts(input.mentions) : kind === 'answer' ? isText(input.seen) : kind === 'remove') ? saved : undefined
  }
  if ('slot' in saved) {
    const { input, audience, state } = saved.sending
    return [saved.slot, state, input.clientMessageId, input.text].every(isText) && [input.mentions, input.memberIds, input.botIds].every(areTexts)
      && Number.isSafeInteger(input.audienceVersion) && [audience.readers, audience.bots].every(Array.isArray) ? saved : undefined
  }
  const one = saved, { input, from, files } = one
  const whole = [input.groupId, input.channelId, input.clientMessageId, input.text, from.memberId, from.group, from.channel].every(isText)
    && Array.isArray(input.mentions) && input.mentions.every(isText) && Number.isFinite(one.order) && Number.isFinite(one.since)
    && (files === undefined || (Array.isArray(files) && files.every(file => isText(file.name) && isText(file.type) && Number.isFinite(file.size))))
  return whole ? one : undefined
}

async function fileOf(key: string, { name, type, size, sha256 }: KeptFile): Promise<File> {
  // The app was closed before all of it was kept.
  if (sha256 === undefined) throw { code: 'unreadable' }
  const parts: Blob[] = []
  for (let piece = 0; piece * PIECE < size; piece++) {
    // Each in a Blob of its own: the WebView can keep those on disk.
    parts.push(new Blob([await unsealed(await groupsKey(), await run('readonly', store => store.get(keyOf(key, piece))))]))
  }
  return new File(parts, name, { type })
}

/**
 * The messages kept of this sign-in, oldest first, and from now on each that is saved. Those of any other sign-in of the
 * same source go. Rejects when they can't be read for now: they stay, for the next time.
 */
export async function openUnsent(source: string, profileId: string): Promise<{ messages: Unsent[]; privately: KeptPrivate[]; changes: GroupChange[] }> {
  const whose = keyOf(source, profileId, ''), none = { messages: [], privately: [], changes: [] }
  if (!keeps() || now?.whose === whose) return none
  const mine = now = { whose, messages: new Map<string, Unsent>() }
  const messageOf = (key: string) => key.slice(whose.length).split('\n')[0]!
  try {
    return await step(async () => {
      const keys = (await run('readonly', store => store.getAllKeys())).map(String), found = new Map<string, Unsent>(), secrets = new Map<string, KeptPrivate>(), changed = new Map<string, GroupChange>()
      for (const key of keys) {
        const id = messageOf(key)
        if (!key.startsWith(whose) || key !== whose + id) continue
        const secret = await run<Uint8Array<ArrayBuffer>>('readonly', store => store.get(key)), lock = await groupsKey()
        // One that does not open with the key that is here never will.
        const one = await unsealed(lock, secret).then(bytes => read(new TextDecoder().decode(bytes))).catch(() => undefined)
        if (!one) continue
        if ('slot' in one) { secrets.set(id, one); continue }
        if ('change' in one) { changed.set(id, one.change); continue }
        const { failed: given, files, ...rest } = one, { groupId, channelId } = one.input
        found.set(id, {
          ...rest, out: true, ...(given ? { state: 'failed' } : { state: 'sending', maybe: true }),
          ...(files ? { files: files.map((file, index) => keptUpload({ groupId, channelId }, file, fileOf(keyOf(key, index), file))) } : {}),
        })
      }
      const goes = (key: string) => key.startsWith(source + '\n') && !(key.startsWith(whose) && [found, secrets, changed].some(kept => kept.has(messageOf(key))))
      if (keys.some(goes)) await drop(goes)
      if (now !== mine) return none
      for (const [id, one] of found) mine.messages.set(id, one)
      return { messages: [...found.values()].sort((a, b) => a.order - b.order), privately: [...secrets.values()], changes: [...changed.values()].sort((a, b) => a.order - b.order) }
    })
  } catch (reason) {
    if (now === mine) now = undefined
    throw reason
  }
}
/** Nobody's from now on, in memory only. What is kept stays. */
export function closeUnsent() { now = undefined }
/** Signed out, or signed in as somebody else: nothing of it stays. */
export function forgetUnsent(source: string) {
  if (now?.whose.startsWith(source + '\n')) now = undefined
  if (keeps()) void step(() => drop(key => key.startsWith(source + '\n'))).catch(failed('unsent messages were not deleted'))
}
/** Whether the phone keeps any, of whoever is signed in. */
export const anyUnsent = async () => keeps() && (await run('readonly', store => store.getAllKeys())).length > 0

/** Keeps a message as it stands now, and its files once they are ready to go up. */
export function saveUnsent(one: Unsent) {
  const mine = now, id = one.input.clientMessageId
  if (!mine) return
  const before = mine.messages.get(id)
  mine.messages.set(id, one)
  const write = () => step(async () => {
    const latest = mine.messages.get(id)
    if (!latest) return
    const { files, state, out: _, found: __, ...rest } = latest
    const kept: Kept = {
      ...rest, ...(state === 'failed' ? { failed: true } : {}),
      ...(files ? { files: files.map(({ name, type, size, located, sha256, kept: whole }) => ({ name, type, size, located, ...(whole === 'whole' ? { sha256 } : {}) })) } : {}),
    }
    await put(mine.whose + id, new TextEncoder().encode(JSON.stringify(kept)))
    // Its files were taken from it.
    if (before?.files && !files) await drop(key => key.startsWith(mine.whose + id + '\n'))
  }).catch(failed('an unsent message is not kept'))
  void write()
  const files = one.files?.map((file, index) => ({ file, index })).filter(({ file }) => !file.kept) ?? []
  if (!files.length) return
  for (const { file } of files) file.kept = 'saving'
  void (async () => {
    for (const { file: upload, index } of files) {
      await readied(upload)
      const file = upload.file!
      for (let piece = 0; piece * PIECE < file.size; piece++) {
        const bytes = await blobBytes(file.slice(piece * PIECE, (piece + 1) * PIECE)) as Uint8Array<ArrayBuffer>
        await step(async () => { if (mine.messages.get(id)?.files) await put(keyOf(mine.whose + id, index, piece), bytes) })
        if (upload.gone) return
      }
      upload.kept = 'whole'
    }
    await write()
  })().catch(failed('a file of an unsent message is not kept'))
}
function saveAs(id: string, what: string, kept: KeptPrivate | KeptChange) {
  const mine = now
  if (mine) void step(() => put(mine.whose + id, new TextEncoder().encode(JSON.stringify(kept)))).catch(failed(`${what} is not kept`))
}
/** Keeps a private message as it stands now. */
export const savePrivate = (slot: string, sending: PrivateSending) => saveAs(sending.input.clientMessageId, 'a private message', { slot, sending })
/** Keeps a change of a message as it stands now. */
export const saveChange = (change: GroupChange) => saveAs(change.input.opId, 'a change of a message', { change })
const away = (whose: string, id: string) =>
  void step(() => drop(key => key === whose + id || key.startsWith(whose + id + '\n'))).catch(failed('an unsent message was not deleted'))
/** It arrived, or its writer removed it. */
export function dropUnsent(id: string) { if (now?.messages.delete(id)) away(now.whose, id) }
export function dropPrivate(id: string) { if (now) away(now.whose, id) }
export const dropChange = dropPrivate
