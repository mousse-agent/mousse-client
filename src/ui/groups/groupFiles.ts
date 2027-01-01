// The files of channel messages. The server keeps them and checks each piece it gives: pictures are read as they come
// near the screen, one at a time, and any other file when it is tapped. Pictures stay in memory only, for as long as the
// messages may be read.
import { base64ToBytes, bytesToBase64 } from '../../connection/speech'
import { blobBytes } from '../../net/engine/stagedFiles'
import { holdFileUrl, releaseFileUrl } from '../lib/fileUrls'
import { closeFileOf, type ReadyFile } from '../lib/openedFile'
import { dropReplyFiles, fetchReplyFile, shareReplyFiles, type ReplyFileReader } from '../lib/replyFiles'
import type { FileInfo, Message, MessageFile, Request } from './contract'
import { codeOf } from './problems'

/** A file of a message, read by the message and its place in it. */
export type FileAt = { groupId: string; channelId: string; messageId: string; file: MessageFile }
/** `url`: it is here. `failed`: why it is not (a code). */
type Picture = { slot: string; blob?: Blob; url?: string; failed?: string; users: number }

/** A picture up to this size shows by itself; a larger one when it is asked for. */
export const SHOWN_BY_ITSELF = 10 * 1024 * 1024
/** How much of the pictures no longer near the screen is kept, so scrolling back does not read them again. */
const KEPT_BYTES = 64 * 1024 * 1024
/** What reading it again would only give again. */
const FINAL = new Set(['gone', 'access_denied', 'invalid_request', 'trust_failed'])

/** The pictures drawn in place. Any other file, also an SVG, is a line that opens it. */
export const isPicture = ({ type }: Pick<FileInfo, 'type'>) => /^image\/(png|jpeg|gif|webp)$/i.test(type)

/** The files of a message that can be read. Their names are another person's: none turns the text around it. */
export function filesOf(message: Message): MessageFile[] {
  if (!Array.isArray(message.files)) return []
  return message.files.flatMap(file => (Number.isSafeInteger(file?.index) && typeof file.name === 'string' && typeof file.type === 'string'
    && /^\d{1,16}$/.test(file.size) && typeof file.sha256 === 'string' ? [{ ...file, name: file.name.replace(/[\u202a-\u202e\u2066-\u2069]/g, '') || 'file' }] : []))
}
/** Its files' names, where a message was written without words. */
export const filesAlone = (message: Message) => (message.fallback === true ? filesOf(message).map(file => file.name).join(', ') : '')

const slotOf = ({ groupId, channelId }: Pick<FileAt, 'groupId' | 'channelId'>) => `${groupId}/${channelId}`
export const fileKey = (at: FileAt) => ['group-file', slotOf(at), at.messageId, at.file.index].join('\n')

/** Another one each time something was taken away: a read that began before gives nothing. */
let turn = {}

/** The file's bytes in order, a piece at a time, for as long as they are `wanted`. */
async function read(request: Request, at: FileAt, wanted: () => boolean, take: (piece: { offset: number; data: string; bytes: Uint8Array<ArrayBuffer> }) => Promise<void> | void) {
  const { groupId, channelId, messageId, file } = at, since = turn
  for (let offset = 0; ;) {
    const piece = await request('groups.files.read', { groupId, channelId, messageId, index: file.index, offset: String(offset) })
    if (since !== turn || !wanted()) throw { code: 'cancelled' }
    if (piece.size !== file.size || piece.sha256 !== file.sha256 || piece.offset !== String(offset)) throw { code: 'trust_failed' }
    const bytes = base64ToBytes(piece.data) as Uint8Array<ArrayBuffer>
    if (piece.more ? !bytes.length : offset + bytes.length !== Number(file.size)) throw { code: 'unavailable' }
    await take({ offset, data: piece.data, bytes })
    offset += bytes.length
    if (!piece.more) return
  }
}

// ---- Pictures ----

const pictures = new Map<string, Picture>()
/** Those to be read, the last one asked for first: it is the one looked at. */
const waiting = new Map<string, { request: Request; at: FileAt }>()
let reading: string | undefined
const listeners = new Set<() => void>()
export function subscribePictures(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export const pictureOf = (key: string): Picture | undefined => pictures.get(key)

function set(key: string, next?: Picture) {
  const before = pictures.get(key)
  if (before?.blob && before.blob !== next?.blob) releaseFileUrl(before.blob)
  // The last one touched is the last one let go of.
  pictures.delete(key)
  if (next) pictures.set(key, next)
  for (const listener of [...listeners]) listener()
}
const withBlob = (picture: Omit<Picture, 'blob' | 'url' | 'failed'>, blob: Blob): Picture => ({ slot: picture.slot, users: picture.users, blob, url: holdFileUrl(blob) })

function letGo() {
  let bytes = 0
  for (const [key, { blob, users }] of [...pictures].reverse()) {
    bytes += blob?.size ?? 0
    if (blob && !users && bytes > KEPT_BYTES) set(key)
  }
}

function readNext() {
  const [key, next] = [...waiting].at(-1) ?? []
  if (reading !== undefined || key === undefined || !next) return
  waiting.delete(key)
  reading = key
  const parts: Blob[] = [], wanted = () => !!pictures.get(key)?.users
  // Each piece in a Blob of its own: the WebView can keep those on disk.
  void read(next.request, next.at, wanted, ({ bytes }) => { parts.push(new Blob([bytes])) }).then(() => {
    const picture = pictures.get(key)
    if (picture) set(key, withBlob(picture, new Blob(parts, { type: next.at.file.type })))
    letGo()
  }, (reason: unknown) => {
    const picture = pictures.get(key), code = codeOf(reason)
    if (!picture) return
    if (code !== 'cancelled') set(key, { slot: picture.slot, users: picture.users, failed: code })
    // Near the screen again before the read had stopped.
    else if (picture.users) waiting.set(key, next)
  }).finally(() => {
    reading = undefined
    readNext()
  })
}

/** Has a picture read, unless it is here, for as long as somebody looks at it. Returns how to stop. */
export function wantPicture(request: Request, at: FileAt): () => void {
  const key = fileKey(at), picture = pictures.get(key)
  set(key, picture ? { ...picture, users: picture.users + 1 } : { slot: slotOf(at), users: 1 })
  if (!picture?.url && !picture?.failed && reading !== key) waiting.set(key, { request, at })
  readNext()
  return () => {
    const now = pictures.get(key)
    if (!now) return
    if (now.users <= 1) waiting.delete(key)
    if (now.users <= 1 && !now.url) set(key)
    else set(key, { ...now, users: now.users - 1 })
  }
}

/** Whether a picture that failed may come another time. */
export const mayComeLater = (code: string) => !FINAL.has(code)
/** Reads a picture that failed again. */
export function readAgain(request: Request, at: FileAt) {
  const key = fileKey(at), picture = pictures.get(key)
  if (!picture?.failed) return
  set(key, { slot: picture.slot, users: picture.users })
  waiting.set(key, { request, at })
  readNext()
}

/** A message sent from here has these: its pictures are not read back. */
export function keepSent({ groupId, channelId, messageId }: Omit<FileAt, 'file'>, files: readonly { type: string; picked: Blob }[]) {
  files.forEach(({ type, picked }, index) => {
    const key = fileKey({ groupId, channelId, messageId, file: { index } as MessageFile })
    // Not one still on its way from the phone's store.
    if (isPicture({ type }) && picked.size) set(key, withBlob(pictures.get(key) ?? { slot: slotOf({ groupId, channelId }), users: 0 }, picked))
  })
  letGo()
}

// ---- Other files ----

/** How much of a picture that is here is handed over at a time. */
const HANDED_BYTES = 1024 * 1024
/** Reads a file for the phone's own store of opened files (`replyFiles.ts`), and names what went wrong as it does. */
export const readerOf = (request: Request, at: FileAt): ReplyFileReader => async (sink, signal) => {
  // A picture is of its own type, whatever it is called.
  const size = Number(at.file.size), mimeType = isPicture(at.file) ? at.file.type.toLowerCase() : 'application/octet-stream'
  const { blob } = pictures.get(fileKey(at)) ?? {}
  for (let offset = 0; blob && offset < blob.size; offset += HANDED_BYTES) {
    const bytes = await blobBytes(blob.slice(offset, offset + HANDED_BYTES))
    if (signal.aborted) throw { code: 'cancelled' }
    await sink({ offset, size: blob.size, data: bytesToBase64(bytes), bytes: bytes.length, mimeType })
  }
  if (blob) return { size: blob.size, mimeType }
  try {
    await read(request, at, () => !signal.aborted, ({ offset, data, bytes }) => sink({ offset, size, data, bytes: bytes.length, mimeType }))
  } catch (reason) {
    const code = codeOf(reason)
    throw { code: code === 'gone' ? 'not_found' : code === 'access_denied' ? 'forbidden' : FINAL.has(code) ? 'file_refused' : code === 'cancelled' ? code : 'deadline_exceeded' }
  }
  return { size, mimeType }
}

/** Brings a file onto the phone, for another app or the person's own pictures. Nothing when that was stopped. */
export async function handedFile(request: Request, at: FileAt, beside?: ReadonlySet<string>): Promise<{ name: string; file: ReadyFile } | undefined> {
  const { name, size } = at.file
  const end = await fetchReplyFile(fileKey(at), { name, size: Number(size) }, readerOf(request, at), undefined, beside)
  if (end.step === 'ready') return { name, file: end }
  if (end.step === 'failed' && end.reason !== 'cancelled') throw { code: 'unavailable' }
  return undefined
}
/** Offers files with the phone's share sheet, with the words of their messages. All of them or, once one is stopped, none. */
export async function shareFiles(request: Request, all: readonly FileAt[], words: string): Promise<void> {
  const together = new Set(all.map(fileKey)), ready: { name: string; file: ReadyFile }[] = []
  for (const at of all) {
    const it = await handedFile(request, at, together)
    if (!it) return
    ready.push(it)
  }
  await shareReplyFiles(ready, words)
}

/** The files of a message, to be sent once more. One that can't be read is left out. */
export async function filesAgain(request: Request, at: Omit<FileAt, 'file'>, files: readonly MessageFile[]): Promise<File[]> {
  const found: File[] = []
  for (const file of files) {
    const { blob } = pictures.get(fileKey({ ...at, file })) ?? {}, parts: Blob[] = blob ? [blob] : []
    try {
      if (!blob) await read(request, { ...at, file }, () => true, ({ bytes }) => { parts.push(new Blob([bytes])) })
    } catch { continue }
    found.push(new File(parts, file.name, { type: file.type }))
  }
  return found
}

/** Access to these channels (`groupId/channelId`) was lost, or the person signed out: nobody sees their files now. */
export function dropFiles(gone: (slot: string) => boolean = () => true) {
  turn = {}
  for (const [key, { slot }] of [...pictures]) if (gone(slot)) { waiting.delete(key); set(key) }
  dropReplyFiles(key => key.startsWith('group-file\n') && gone(key.split('\n')[1]!))
  closeFileOf(gone)
}
