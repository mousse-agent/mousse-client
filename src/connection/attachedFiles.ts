// Files sent with a message and kept in the thread's attachment folder on its computer
// (`<temp>/mousse-attachments/<threadId>/<unique>-<name>`), named by their path in the message's `[Attached files: …]`
// marker. The computer hands one to a device only by a path directly in that folder (`thread.attachedFile`, in pages),
// after the desktop's shared/bridge/threadFiles.ts and main/ipc/remoteAttachments.ts.
import { NetError } from '../net/errors'
import type { HandedFilePiece } from './handedFiles'

/** The folder a thread's attached files are kept in, under the computer's temporary folder. */
export const THREAD_ATTACHMENTS_FOLDER = 'mousse-attachments'
/** A thread id as a folder name: nothing that leaves the folder. */
const THREAD_ATTACHMENTS_THREAD = /^[A-Za-z0-9_-]{1,128}$/

/**
 * Whether `path`, as a message names it, is a file directly in the attachment folder of thread `threadId` (its id on its
 * own computer): `<…>/mousse-attachments/<threadId>/<file>`, absolute (a drive, a network share or a POSIX root). By its
 * words only; the thread's computer checks the real path before it reads anything.
 */
export function isThreadAttachmentPath(threadId: string, path: string): boolean {
  const value = path.trim()
  // A drive (`C:\`), a network share (`\\server\share\`) or a POSIX root; nothing relative.
  const absolute = /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\/]+\\[^\\/]+\\/.test(value) || (value.startsWith('/') && !value.startsWith('//'))
  if (!THREAD_ATTACHMENTS_THREAD.test(threadId) || !absolute) return false
  const parts = value.split(/[\\/]+/)
  if (parts.length < 4) return false
  const [folder, thread, file] = parts.slice(-3)
  return folder === THREAD_ATTACHMENTS_FOLDER && thread === threadId && !!file && file !== '.' && file !== '..'
}

/** The largest attached file the computer hands over (`REMOTE_BOT_FILE_BYTES`); one that says it is larger is refused. */
export const ATTACHED_FILE_MAX_BYTES = 25 * 1024 * 1024
/** Pages asked for at once: a file is hundreds of small pages, so one at a time would be slow over a relay. */
export const ATTACHED_FILE_PAGES_AT_ONCE = 4
/** Waits before a page refused as busy is asked for again. */
export const ATTACHED_FILE_BUSY_WAITS_MS: readonly number[] = [500, 2_000, 5_000]

type Call = (method: string, params: Record<string, unknown>) => Promise<unknown>

interface Page {
  name: string
  mime: string
  size: number
  mtimeMs?: number
  data: string
  bytes: number
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** How many bytes a base64 text holds, or -1 when it is not base64. */
function base64Bytes(data: string): number {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) return -1
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return (data.length / 4) * 3 - padding
}

const broken = () => new NetError('bad_answer', 'The computer sent a piece of the file that could not be read.')
const changed = () => new NetError('file_changed', 'The file changed while it was read. Try again.', { reason: 'changed' })
const stopped = () => new NetError('cancelled', 'Stopped.')

/** One page as the computer answers it: `{ name, mime, size, offset, dataB64, mtimeMs? }`. */
function pageOf(value: unknown, offset: number): Page {
  if (!isObject(value)) throw broken()
  const { name, mime, size, dataB64, mtimeMs } = value
  if (typeof name !== 'string' || typeof mime !== 'string' || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw broken()
  if (value.offset !== offset || typeof dataB64 !== 'string' || (mtimeMs !== undefined && typeof mtimeMs !== 'number')) throw broken()
  const bytes = base64Bytes(dataB64)
  if (bytes < 0 || offset + bytes > size) throw broken()
  return { name, mime, size, data: dataB64, bytes, ...(typeof mtimeMs === 'number' ? { mtimeMs } : {}) }
}

/**
 * Reads the file at `path` in the attachment folder of thread `threadId` from the computer, whole, and gives each piece
 * to `sink` in order (so it is never held whole here). The first page says the file's size and the page length; the
 * rest are asked for a few at once, and each must be of the same version of the file as the first. `signal` stops it
 * between pages. A failed call throws the computer's error: an older computer refuses the call itself.
 */
export async function readAttachedFile(
  call: Call,
  threadId: string,
  path: string,
  sink: (piece: HandedFilePiece) => Promise<void> | void,
  signal?: AbortSignal,
  options: { pagesAtOnce?: number; busyWaitsMs?: readonly number[] } = {},
): Promise<{ size: number; mimeType: string; name: string }> {
  const waits = options.busyWaitsMs ?? ATTACHED_FILE_BUSY_WAITS_MS
  const page = async (offset: number): Promise<Page> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return pageOf(await call('thread.attachedFile', { threadId, path, offset }), offset)
      } catch (error) {
        const wait = waits[attempt]
        if (wait === undefined || !(error instanceof NetError) || error.code !== 'rate_limited' || signal?.aborted) throw error
        await new Promise((resolve) => setTimeout(resolve, wait))
      }
    }
  }
  if (signal?.aborted) throw stopped()
  const first = await page(0)
  // The computer refuses a larger file; one that says otherwise is not believed.
  if (first.size > ATTACHED_FILE_MAX_BYTES) throw new NetError('file_too_large', `${first.name} is too large to open on the phone.`)
  const { size } = first
  // Every page but the last is whole, so the first one's length is the page length.
  const pageBytes = first.bytes
  if (size > 0 && pageBytes === 0) throw broken()
  const piece = (offset: number, at: Page): HandedFilePiece => ({ offset, size, data: at.data, bytes: at.bytes, mimeType: first.mime })
  await sink(piece(0, first))
  const offsets: number[] = []
  for (let offset = pageBytes; offset < size; offset += pageBytes) offsets.push(offset)
  const asked: Array<{ offset: number; page: Promise<Page> }> = []
  let next = 0
  const ask = () => {
    const offset = offsets[next++]!
    const answer = page(offset)
    // Read in order below; one that fails before its turn is not left unheard.
    answer.catch(() => undefined)
    asked.push({ offset, page: answer })
  }
  while (asked.length < Math.max(1, options.pagesAtOnce ?? ATTACHED_FILE_PAGES_AT_ONCE) && next < offsets.length) ask()
  while (asked.length) {
    if (signal?.aborted) throw stopped()
    const { offset, page: answer } = asked.shift()!
    const at = await answer
    // Pages of two versions would make a file that never was.
    if (at.size !== size || at.mtimeMs !== first.mtimeMs || at.bytes !== Math.min(pageBytes, size - offset)) throw changed()
    if (signal?.aborted) throw stopped()
    await sink(piece(offset, at))
    if (next < offsets.length) ask()
  }
  return { size, mimeType: first.mime, name: first.name }
}
