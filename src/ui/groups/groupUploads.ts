// Files on their way into channel messages. One picked goes up at once, while the words are written, and a send waits for
// what is left. The server takes them a piece at a time and says how far it is, so one that stopped goes on from there.
// Those of a draft are kept in memory, for as long as the app runs, and those of a message in `unsentStore.ts` too.
import { bytesToBase64 } from '../../connection/speech'
import { sha256Hasher } from '../../net/crypto'
import { blobBytes, HASH_STEP_BYTES, nextTask } from '../../net/engine/stagedFiles'
import { holdFileUrl, releaseFileUrl } from '../lib/fileUrls'
import { withoutPhotoDetails } from '../lib/photoDetails'
import { openTypeOf, savedName } from '../lib/replyFiles'
import { FILE_PIECE, operationId, type Request } from './contract'
import { isPicture } from './groupFiles'
import { codeOf } from './problems'

type Place = { groupId: string; channelId: string }
export type UploadStep = { at: 'waiting' } | { at: 'sending'; percent: number } | { at: 'done' } | { at: 'failed'; code: string }
export type Upload = {
  readonly id: string
  readonly place: Place
  readonly name: string
  readonly type: string
  /** How many bytes it has. */
  size: number
  /** What was picked: once it is `copied`, a copy that stays. */
  picked: File
  copied: Promise<void>
  /** An address of the picture picked, once it is copied. */
  url?: string
  /** Nobody needs it any more. */
  gone?: true
  step: UploadStep
  /** What goes up: the picked file, without a photo's details. */
  file?: File
  /** A photo of a kind they can't be taken out of. */
  located?: boolean
  sha256?: string
  /** These three are on their way (`readied`). */
  readied?: Promise<void>
  /** The phone's store has it, or takes it now (`unsentStore.ts`). */
  kept?: 'whole' | 'saving'
  uploadId?: string
  /** How many of its bytes the server has. */
  sent?: number
  /** Its way up now, and how to end that. */
  run?: { ends: Promise<void>; stop(code: string): void }
}

const NONE: readonly Upload[] = []
/** What going on later does not change. */
const FINAL = new Set(['unreadable', 'cancelled', 'access_denied', 'not_found', 'invalid_request', 'limit', 'storage_unavailable', 'update_required', 'unsupported'])
const boxes = new Map<string, readonly Upload[]>()
/** How each channel's server is asked, and whether it may be written to now. */
const links = new Map<string, { request: Request; ready: boolean }>()
/** One file of a channel at a time, in the order they were picked. */
const lines = new Map<string, Promise<unknown>>()
const listeners = new Set<() => void>()
const tell = () => { for (const listener of [...listeners]) listener() }
export function subscribeUploads(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const slotOf = ({ groupId, channelId }: Place) => `${groupId}/${channelId}`
/** The box under the replies to a message, with a draft and files of its own. That of the channel itself is its slot. */
export const repliesBox = (slot: string, parentId: string) => `${slot}/${parentId}`
export const channelOf = (box: string) => box.split('/', 2).join('/')
/** The files in a message box. */
export const boxFiles = (box: string) => boxes.get(box) ?? NONE
export const stepOf = (upload: Upload) => upload.step
/** How much of a file is there, also while it waits to go on. */
export const percentOf = ({ sent = 0, size }: Upload) => (size ? Math.floor(sent / size * 100) : 0)
/** How many bytes of these files are there, of all they have. */
export const bytesOf = (uploads: readonly Upload[]) => ({
  sent: uploads.reduce((sum, { sent = 0 }) => sum + sent, 0), all: uploads.reduce((sum, { size }) => sum + size, 0),
})
/** Whether trying again can help. */
export const mayGoOn = (upload: Upload) => upload.step.at === 'failed' && upload.step.code !== 'unreadable'

function setStep(upload: Upload, step: UploadStep) {
  upload.step = step
  tell()
}
function setBox(box: string, files: readonly Upload[]) {
  if (files.length) boxes.set(box, files)
  else boxes.delete(box)
  tell()
}

/** How much of a file is put together at a time as it is copied. */
const COPY_STEP_BYTES = 4 * 1024 * 1024
/**
 * A copy of a picked file, for as long as it is needed. Android gives a photo just picked another time of change about
 * two seconds later, and its WebView then reads no more of it. So it is read through at once, in one go where it can be.
 */
async function copyOf(file: File): Promise<File> {
  const copied: Blob[] = []
  if (typeof file.stream === 'function') {
    const reader = file.stream().getReader()
    let parts: Uint8Array[] = [], bytes = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (value) { parts.push(value); bytes += value.length }
      if (bytes >= COPY_STEP_BYTES || done) { copied.push(new Blob(parts as BlobPart[])); parts = []; bytes = 0 }
      if (done) break
    }
  } else for (let at = 0; at < file.size; at += COPY_STEP_BYTES) copied.push(new Blob([await blobBytes(file.slice(at, at + COPY_STEP_BYTES)) as BlobPart]))
  const copy = new File(copied, file.name, { type: file.type })
  if (copy.size !== file.size) throw { code: 'unreadable' }
  return copy
}

const utf8 = (text: string) => new TextEncoder().encode(text).length
/** As the server takes it: no folder, no control character, at most 255 bytes, with its extension when it is cut. */
function nameOf(name: string) {
  const safe = savedName(name.replace(/\p{Cc}|\p{Cs}/gu, '_'))
  if (/^\.+$/.test(safe)) return 'file'
  const [, stem, extension] = /^(.*?)(\.[^.]{1,16})?$/su.exec(safe)!
  const letters = [...stem!]
  while (utf8(letters.join('') + (extension ?? '')) > 255) letters.pop()
  return letters.join('') + (extension ?? '')
}
const isType = (type: string) => type.length <= 127 && /^[!-~]+$/.test(type) && /^[^/;]+\/[^/;]+$/.test(type)

async function hashOf(file: File) {
  const hash = sha256Hasher()
  for (let at = 0; at < file.size; at += HASH_STEP_BYTES) {
    hash.update(await blobBytes(file.slice(at, at + HASH_STEP_BYTES)))
    await nextTask()
  }
  return Array.from(hash.digest(), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Makes what goes up of a picked file, once: without a photo's details, and its hash. */
export function readied(upload: Upload): Promise<void> {
  if (!upload.readied) {
    upload.readied = (async () => {
      await upload.copied
      if (upload.file) return
      const { file, left } = await withoutPhotoDetails(upload.picked)
      Object.assign(upload, { sha256: await hashOf(file), file, size: file.size, located: left })
    })()
    upload.readied.catch(() => { upload.readied = undefined })
  }
  return upload.readied
}

/** `step` runs each request and each read of the file, so what stops the upload ends it at once. */
async function goUp(upload: Upload, step: <T>(work: Promise<T>) => Promise<T>) {
  const { place, name, type } = upload
  // A file that was moved or deleted as it was picked can't be read.
  const read = <T,>(work: Promise<T>) => step(work.catch(() => { throw { code: 'unreadable' } }))
  if (!upload.file) await read(readied(upload))
  const file = upload.file!
  const ask: Request = (method, input) => step(links.get(slotOf(place))?.request(method, input) ?? Promise.reject({ code: 'offline' }))
  let now = await ask('groups.files.begin', { ...place, name, type, size: String(file.size), sha256: upload.sha256! })
  upload.uploadId = now.uploadId
  while (!now.complete) {
    const offset = Number(now.offset)
    upload.sent = offset
    setStep(upload, { at: 'sending', percent: percentOf(upload) })
    const bytes = await read(blobBytes(file.slice(offset, offset + FILE_PIECE)))
    now = await ask('groups.files.part', { uploadId: now.uploadId, offset: now.offset, data: bytesToBase64(bytes) })
    if (!now.complete && Number(now.offset) <= offset) throw { code: 'unavailable' }
  }
  upload.sent = file.size
}

function start(upload: Upload): Promise<void> {
  if (upload.run) return upload.run.ends
  let stop!: (code: string) => void
  const stopped = new Promise<never>((_, reject) => { stop = code => reject({ code }) })
  stopped.catch(() => {})
  const slot = slotOf(upload.place)
  const ends = (async () => {
    const before = lines.get(slot)
    await Promise.race([before, stopped])
    setStep(upload, { at: 'sending', percent: percentOf(upload) })
    await goUp(upload, work => Promise.race([work, stopped]))
  })().then(() => {
    upload.run = undefined
    setStep(upload, { at: 'done' })
  }, (reason: unknown) => {
    upload.run = undefined
    setStep(upload, { at: 'failed', code: codeOf(reason) })
    throw reason
  })
  ends.catch(() => {})
  lines.set(slot, Promise.allSettled([lines.get(slot), ends]))
  upload.run = { ends, stop }
  upload.step = { at: 'waiting' }
  tell()
  return ends
}

/** The bytes are here to stay: a picture shows from now on. */
function here(upload: Upload, copy: File) {
  upload.picked = copy
  if (upload.gone || !isPicture(upload)) return
  upload.url = holdFileUrl(copy)
  tell()
}

/** What the phone's store says of a file, and what `read` gives of it: the file as it goes up. */
export function keptUpload(place: Place, about: Pick<Upload, 'name' | 'type' | 'size' | 'sha256' | 'located'>, read: Promise<File>): Upload {
  const { name, type } = about
  const upload: Upload = {
    ...about, id: operationId(), place, picked: new File([], name, { type }), step: { at: 'waiting' }, kept: 'whole',
    copied: read.then(file => {
      upload.file = file
      here(upload, file)
    }),
  }
  upload.copied.catch(() => {})
  return upload
}

/** Puts picked files into a box of a channel and begins to send them. */
export function addFiles(place: Place, picked: readonly File[], box = slotOf(place)) {
  const added = picked.map((file): Upload => {
    const name = nameOf(file.name || 'file'), type = isType(file.type) ? file.type : openTypeOf(name)
    const upload: Upload = {
      id: operationId(), place, name, type, size: file.size, picked: file, step: { at: 'waiting' },
      copied: copyOf(file).then(copy => here(upload, copy)),
    }
    upload.copied.catch(() => {})
    return upload
  })
  setBox(box, [...boxFiles(box), ...added])
  if (links.get(slotOf(place))?.ready) for (const upload of added) void start(upload)
}

export const linkOf = (slot: string) => links.get(slot)
/**
 * How a channel's server is asked from now on. Once it can be written to again, what had stopped for that goes on.
 * Returns whether that is now.
 */
export function linkUploads(slot: string, request: Request, ready: boolean) {
  const before = links.get(slot)
  links.set(slot, { request, ready })
  if (!ready || before?.ready) return false
  for (const [box, uploads] of boxes) if (channelOf(box) === slot) for (const upload of uploads) {
    const { step } = upload
    if (step.at === 'waiting' || (step.at === 'failed' && !FINAL.has(step.code))) void start(upload)
  }
  return true
}

export function goOn(uploads: readonly Upload[]) {
  for (const upload of uploads) if (mayGoOn(upload)) void start(upload)
}

/** Nothing more of these files goes up for now. */
export function stopFiles(uploads: readonly Upload[] = NONE) {
  for (const upload of uploads) upload.run?.stop('cancelled')
}
/** Lets go of files: nothing more of them goes up, and their pictures go. The server drops what it has of them. */
export function letGoOfFiles(uploads: readonly Upload[] = NONE) {
  stopFiles(uploads)
  for (const upload of uploads) {
    if (upload.url && !upload.gone) releaseFileUrl(upload.picked)
    upload.gone = true
  }
}
export function removeFile(box: string, upload: Upload) {
  setBox(box, boxFiles(box).filter(one => one !== upload))
  letGoOfFiles([upload])
}
/** Takes the files out of a box, for the message they go with. */
export function takeFiles(box: string): readonly Upload[] {
  const files = boxFiles(box)
  setBox(box, NONE)
  return files
}

/**
 * The IDs of these uploads once each has arrived; one that failed or stopped goes on first. `anew`: the server is asked
 * again also for those that had arrived.
 */
export async function arrived(uploads: readonly Upload[], anew = false): Promise<string[]> {
  await Promise.all(uploads.map(upload => (upload.step.at === 'done' && !anew ? undefined : start(upload))))
  return uploads.map(upload => upload.uploadId!)
}

/** These channels (`groupId/channelId`) are no longer this person's to write in. */
export function dropUploads(gone: (slot: string) => boolean = () => true) {
  for (const [box, files] of [...boxes]) if (gone(channelOf(box))) { setBox(box, NONE); letGoOfFiles(files) }
  for (const slot of [...links.keys()]) if (gone(slot)) links.delete(slot)
}
