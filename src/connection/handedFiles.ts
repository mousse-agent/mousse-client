// Files a reply hands the person (Mousse's `files_attach`): a record on the reply (`handedFiles`, each with an `hf_` id),
// never a path the phone reads out of the words. The computer hands a file over only by the reply and the file's id
// (`thread.handedFile`, in pieces), and says what each file is now (`thread.handedFileStates`). After the desktop's
// shared/handedFiles.ts and mms/handedFiles/read.ts.
import { READER_APPLET_MIME } from '../net/accessByPerson'
import { NetError } from '../net/errors'

/** What a handed file is, from its first bytes and its name, as the computer says: the card's icon. A reader's may be an applet. */
export type HandedFileType = 'image' | 'pdf' | 'text' | 'document' | 'applet' | 'other'

/** A file a reply hands over, as the phone shows it. Its path on the computer is never used here. */
export interface HandedFileRef {
  /** `hf_<uuid>`, unique in its thread. */
  id: string
  name: string
  size: number
  type: HandedFileType
  caption?: string
}

/** What a handed file is now: as handed, changed since, gone, or in a place other devices may never read. */
export type HandedFileState = 'ready' | 'changed' | 'gone' | 'unavailable'

/** Files one reply holds (`MAX_HANDED_FILES`). */
export const MAX_HANDED_FILES = 10
/** The largest file the computer reads in large pieces; past it, a piece is at most `HANDED_FILE_LARGE_PIECE_BYTES`. */
export const HANDED_FILE_PREVIEW_BYTES = 25 * 1024 * 1024
export const HANDED_FILE_LARGE_PIECE_BYTES = 1024 * 1024
/** The piece a smaller file is read in: one reply each, small enough for a slow link. */
export const HANDED_FILE_PIECE_BYTES = 2 * 1024 * 1024

const TYPES: readonly HandedFileType[] = ['image', 'pdf', 'text', 'document', 'other']
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** By the type a reader's attachment has. */
const typeOf = (mime: unknown): HandedFileType =>
  mime === READER_APPLET_MIME ? 'applet' : mime === 'application/pdf' ? 'pdf' : typeof mime !== 'string' ? 'other' : mime.startsWith('image/') ? 'image' : mime.startsWith('text/') ? 'text' : 'other'

/** The handed files of a reply as stored on the computer: each well-formed one once, at most `MAX_HANDED_FILES`. */
export function handedFilesOf(value: unknown): HandedFileRef[] {
  if (!Array.isArray(value)) return []
  // Each file once: a reply that hands the same file twice shows one card.
  const seen = new Set<string>()
  return value.slice(0, MAX_HANDED_FILES).flatMap((item): HandedFileRef[] => {
    if (!isObject(item)) return []
    const { id, name, size, type, mime, caption, path, modifiedAt } = item
    if (typeof id !== 'string' || !id || id.length > 256 || typeof name !== 'string' || !name.trim()) return []
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return []
    // The same file is the same place, size and change time (the desktop's rule); its path is used for nothing else.
    const changed = typeof modifiedAt === 'string' || typeof modifiedAt === 'number' ? String(modifiedAt) : ''
    const same = typeof path === 'string' && path ? `${path}\n${size}\n${changed}` : `id\n${id}`
    if (seen.has(same) || seen.has(`id\n${id}`)) return []
    seen.add(same)
    seen.add(`id\n${id}`)
    return [{
      id,
      name: name.slice(0, 120),
      size,
      type: TYPES.includes(type as HandedFileType) ? (type as HandedFileType) : typeOf(mime),
      ...(typeof caption === 'string' && caption.trim() ? { caption: caption.slice(0, 120) } : {}),
    }]
  })
}

/** One piece of a handed file: its bytes as base64 (as the computer sent them) and where they go. */
export interface HandedFilePiece {
  offset: number
  size: number
  /** Base64 of this piece's bytes. */
  data: string
  /** How many bytes `data` holds. */
  bytes: number
  /** `image/…`, `application/pdf`, or `application/octet-stream`, by the file's first bytes. */
  mimeType: string
}

type Call = (method: string, params: Record<string, unknown>) => Promise<unknown>

/** How many bytes a base64 text holds, or -1 when it is not base64. */
function base64Bytes(data: string): number {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) return -1
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return (data.length / 4) * 3 - padding
}

const broken = () => new NetError('bad_answer', 'The computer sent a piece of the file that could not be read.')
const changed = () => new NetError('file_changed', 'The file changed while it was read. Try again.', { reason: 'changed' })

/**
 * Reads the file `file` of the reply `messageId` from the computer, piece by piece from the start, and gives each piece
 * to `sink` in order (so a large file never has to be held whole). Each piece is checked against the first: the same
 * size and change time, the next offset. `signal` stops it between pieces. A failed call throws its error.
 */
export async function readHandedFile(
  call: Call,
  threadId: string,
  messageId: string,
  file: Pick<HandedFileRef, 'id' | 'size'>,
  sink: (piece: HandedFilePiece) => Promise<void> | void,
  signal?: AbortSignal,
): Promise<{ size: number; mimeType: string }> {
  const length = file.size > HANDED_FILE_PREVIEW_BYTES ? HANDED_FILE_LARGE_PIECE_BYTES : HANDED_FILE_PIECE_BYTES
  let first: { size: number; mtimeMs?: number; mimeType: string } | undefined
  let received = 0
  for (;;) {
    if (signal?.aborted) throw new NetError('cancelled', 'Stopped.')
    const value = await call('thread.handedFile', { threadId, messageId, fileId: file.id, offset: received, length })
    if (!isObject(value)) throw broken()
    const { size, offset, data, mtimeMs, mimeType } = value
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || offset !== received || typeof data !== 'string') throw broken()
    const bytes = base64Bytes(data)
    if (bytes < 0 || received + bytes > size) throw broken()
    first ??= { size, mimeType: typeof mimeType === 'string' ? mimeType : 'application/octet-stream', ...(typeof mtimeMs === 'number' ? { mtimeMs } : {}) }
    if (size !== first.size || (typeof mtimeMs === 'number' ? mtimeMs : undefined) !== first.mtimeMs) throw changed()
    if (bytes === 0 && received < size) throw changed()
    await sink({ offset: received, size, data, bytes, mimeType: first.mimeType })
    received += bytes
    if (received >= size) return { size, mimeType: first.mimeType }
  }
}

/** What each handed file of the reply `messageId` is now, by id. */
export async function readHandedFileStates(call: Call, threadId: string, messageId: string): Promise<Map<string, HandedFileState>> {
  const value = await call('thread.handedFileStates', { threadId, messageId })
  const files = isObject(value) && Array.isArray(value.files) ? value.files : []
  const states = new Map<string, HandedFileState>()
  for (const entry of files) {
    if (!isObject(entry) || typeof entry.id !== 'string') continue
    const state = entry.state
    if (state === 'ready' || state === 'changed' || state === 'gone' || state === 'unavailable') states.set(entry.id, state)
  }
  return states
}
