// Pictures a thread shows that the phone does not have: a picture file a reply names by its path on the computer
// (`thread.replyImage`, read in pieces), and an image of a message sent without its bytes (`thread.messageImage`; a long
// thread sends its older images by name and type only). The computer hands over only what the named message shows,
// and only bytes that read as a picture (never SVG).
import { NetError } from '../net/errors'

/** A picture read from the computer: its type and its bytes. */
export interface ThreadPicture {
  mimeType: string
  bytes: Uint8Array
}

/** The types a picture must turn out to be once read: never SVG, which can carry scripts. */
export const SHOWN_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
/** The largest picture file the computer hands over for a reply. */
export const REPLY_IMAGE_MAX_BYTES = 25 * 1024 * 1024
/** How much of the file one call asks for: small enough for one reply on a slow link. */
export const REPLY_IMAGE_PIECE_BYTES = 2 * 1024 * 1024

type Call = (method: string, params: Record<string, unknown>) => Promise<unknown>

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function decodeBase64(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

const broken = () => new NetError('bad_answer', 'The computer sent a picture that could not be read.')
const changed = () => new NetError('conflict', 'The picture changed while it was read.', { reason: 'changed' })

interface Piece {
  mimeType: string
  size: number
  offset: number
  mtimeMs?: number
  bytes: Uint8Array
}

function pieceOf(value: unknown): Piece | undefined {
  if (!isObject(value)) return undefined
  const { mimeType, size, offset, mtimeMs, data } = value
  if (typeof mimeType !== 'string' || typeof data !== 'string') return undefined
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return undefined
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > size) return undefined
  let bytes: Uint8Array
  try {
    bytes = decodeBase64(data)
  } catch {
    return undefined
  }
  if (offset + bytes.length > size) return undefined
  return { mimeType, size, offset, bytes, ...(typeof mtimeMs === 'number' ? { mtimeMs } : {}) }
}

/**
 * The picture file `src` names in the reply `messageId` of the thread, as the computer reads it: piece by piece from
 * the start, each piece checked against the first (the same size, type and change time) so a file rewritten while it
 * is read never shows as two halves. A failed call throws its error (`NetError`, with the computer's code).
 */
export async function readReplyImage(call: Call, threadId: string, messageId: string, src: string): Promise<ThreadPicture> {
  let whole: Uint8Array | undefined
  let first: Piece | undefined
  let received = 0
  for (;;) {
    const piece = pieceOf(await call('thread.replyImage', { threadId, messageId, src, offset: received, length: REPLY_IMAGE_PIECE_BYTES }))
    if (!piece) throw broken()
    if (piece.size > REPLY_IMAGE_MAX_BYTES) throw new NetError('image_too_large', 'That picture is too large to show here.')
    if (!SHOWN_IMAGE_TYPES.has(piece.mimeType)) throw new NetError('not_an_image', 'That file is not a picture.')
    if (piece.size === 0) throw new NetError('not_an_image', 'That file is empty.')
    whole ??= new Uint8Array(piece.size)
    first ??= piece
    if (piece.offset !== received || piece.size !== whole.length || piece.mimeType !== first.mimeType || piece.mtimeMs !== first.mtimeMs) throw changed()
    whole.set(piece.bytes, received)
    received += piece.bytes.length
    if (received === whole.length) return { mimeType: first.mimeType, bytes: whole }
    // The file shrank while it was read: stop rather than ask for bytes that are not there.
    if (piece.bytes.length === 0) throw changed()
  }
}

/** The image at `index` of a message or a queued message, which the thread sent by name and type only. */
export async function readMessageImage(call: Call, threadId: string, owner: { messageId: string } | { queueItemId: string }, index: number): Promise<ThreadPicture> {
  const value = await call('thread.messageImage', { threadId, ...owner, index })
  if (!isObject(value) || typeof value.mimeType !== 'string' || typeof value.data !== 'string') throw broken()
  // The same raster types a message's images may have (`timelineItems.ts`), never SVG.
  if (!/^image\/(png|jpe?g|gif|webp|bmp|heic|heif|avif)$/i.test(value.mimeType)) throw new NetError('not_an_image', 'That image can’t be shown here.')
  let bytes: Uint8Array
  try {
    // An image sent from a phone is kept as its data URL: its bytes are what follows the comma.
    bytes = decodeBase64(value.data.replace(/^data:[^,]*;base64,/i, ''))
  } catch {
    throw broken()
  }
  if (!bytes.length) throw broken()
  return { mimeType: value.mimeType, bytes }
}
