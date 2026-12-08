// A thread's files on its computer, as Mousse Mobile's Files screen (core/src/workspace.rs): list a folder of the
// thread's workspace (`routed.files.list`), read a file as text (`routed.files.read`) or a picture piece by piece
// (`routed.files.readAsset`). Each is a routed row of the desktop (mousse/src/shared/bridge/routed.ts) that takes the
// thread and a path relative to its folder; a reply too large for one RPC reply comes paged (`routed.page`).
import { equalBytes, fromUtf8 } from '../net/bytes'
import { sha256 } from '../net/crypto'
import { NetError } from '../net/errors'
import type { RpcOptions, SessionLink } from '../net/session'
import { needsComputerGrant, routedCall } from './terminals'

export interface WorkspaceEntry {
  name: string
  /** Relative to the thread's folder, `/`-separated; '' is the folder itself. */
  path: string
  directory: boolean
}

export type WorkspacePreview =
  | { kind: 'text'; content: string }
  | { kind: 'image'; mimeType: string; bytes: Uint8Array }

export interface ThreadFiles {
  /** Whether this phone can browse the thread's files: the computer has the rows and lets this phone call them. */
  supported(threadId: string): Promise<boolean>
  /** The folder at `path` ('' for the thread's folder), in the computer's order. */
  list(threadId: string, path: string): Promise<WorkspaceEntry[]>
  /** A file as text, or as a picture when its name says it is one. */
  preview(threadId: string, path: string): Promise<WorkspacePreview>
}

type Link = Pick<SessionLink, 'rpc'>

/** The rows the Files screen calls. */
export const FILES_ROWS = ['files.list', 'files.read', 'files.readAsset'] as const
/** Names Mousse Mobile shows as a picture; anything else is read as text. */
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i
/** Bytes per `files.readAsset` piece, and the largest picture read, as on Mousse Mobile. */
export const IMAGE_PIECE = 1024 * 1024
export const IMAGE_CAP = 100 * IMAGE_PIECE
/** The most a paged reply may be: what the computer holds for one caller. */
const PAGED_MAX_BYTES = 32 * 1024 * 1024

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const bad = (what: string): never => {
  throw new NetError('bad_request', `The computer sent an unexpected answer to ${what}.`)
}

function decodeBase64(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * A routed read whose reply may be paged: `{ ok: true, paged: { id, bytes, pages, sha256 } }` is fetched page by page
 * with `routed.page`, checked against its length and hash, and read as the routed reply it stands for.
 */
export async function routedRead(link: Link, method: string, params: Record<string, unknown>, options?: RpcOptions): Promise<Record<string, unknown>> {
  const reply = await link.rpc(`routed.${method}`, params, options)
  if (!isObject(reply) || reply.ok !== true || !isObject(reply.paged)) return routedCall({ rpc: async () => reply }, method, params)
  const { id, bytes, pages, sha256: hash } = reply.paged
  if (
    typeof id !== 'string' || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) ||
    typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > PAGED_MAX_BYTES ||
    typeof pages !== 'number' || !Number.isSafeInteger(pages) || pages < 1 || pages > 2048
  ) return bad(method)
  const whole = new Uint8Array(bytes)
  let received = 0
  for (let index = 0; index < pages; index++) {
    const page = await routedCall(link, 'page', { id, index }, options)
    if (page.index !== index || typeof page.data !== 'string') bad(method)
    let data: Uint8Array
    try {
      data = decodeBase64(page.data as string)
    } catch {
      return bad(method)
    }
    if (received + data.length > whole.length) bad(method)
    whole.set(data, received)
    received += data.length
  }
  const expected = new Uint8Array((hash.match(/../g) ?? []).map((pair) => parseInt(pair, 16)))
  if (received !== whole.length || !equalBytes(sha256(whole), expected)) bad(method)
  let body: unknown
  try {
    body = JSON.parse(fromUtf8(whole))
  } catch {
    return bad(method)
  }
  return routedCall({ rpc: async () => body }, method, params)
}

/** What to say when a Files call failed; `fallback` when the computer gave no reason. */
export function filesMessage(error: unknown, fallback: string): string {
  if (error instanceof NetError) {
    if (needsComputerGrant(error)) return 'Files need this phone to have the access this computer gives its other computers.'
    if (error.reason === 'work_off') return 'This computer lets this phone view threads only.'
    if (error.code === 'upgrade_required' || error.code === 'unsupported_version') return 'Update Mousse on this computer to see its files from the phone.'
    if (error.code === 'deadline_exceeded' || error.code === 'peer_offline' || error.code === 'route_unreachable') return 'The computer didn’t answer.'
    if (error.code === 'forbidden' && error.message === 'forbidden') return 'This computer does not let this phone see its files.'
    if (error.message && error.message !== error.code) return error.message
  }
  return fallback
}

export class SessionFiles implements ThreadFiles {
  private routes?: Promise<Record<string, unknown> | undefined>

  constructor(private readonly link: Link) {}

  /** The routed rows this computer accepts (`net.info`'s `routed`); undefined from a Mousse that does not say. */
  private routed(): Promise<Record<string, unknown> | undefined> {
    this.routes ??= this.link.rpc('net.info', {}).then(
      (info) => (isObject(info) && isObject(info.routed) ? info.routed : undefined),
      (error: unknown) => {
        this.routes = undefined
        throw error
      },
    )
    return this.routes
  }

  async supported(threadId: string): Promise<boolean> {
    const routed = await this.routed()
    if (!routed || !FILES_ROWS.every((row) => row in routed)) return false
    // `net.info` lists the rows whether or not this phone may call them: ask once, so a phone without the grant is
    // not offered a screen that can only be refused.
    try {
      await this.list(threadId, '')
      return true
    } catch (error) {
      if (needsComputerGrant(error) || (error instanceof NetError && error.reason === 'work_off')) return false
      throw error
    }
  }

  async list(threadId: string, path: string): Promise<WorkspaceEntry[]> {
    const result = await routedRead(this.link, 'files.list', { threadId, path })
    if (!Array.isArray(result.entries)) return bad('files.list')
    return result.entries.map((entry) => {
      if (!isObject(entry) || typeof entry.name !== 'string' || typeof entry.path !== 'string') return bad('files.list')
      if (entry.kind !== 'directory' && entry.kind !== 'file') return bad('files.list')
      return { name: entry.name, path: entry.path, directory: entry.kind === 'directory' }
    })
  }

  async preview(threadId: string, path: string): Promise<WorkspacePreview> {
    if (PICTURE.test(path)) return this.picture(threadId, path)
    const file = await routedRead(this.link, 'files.read', { threadId, path })
    if (typeof file.content !== 'string') return bad('files.read')
    if (file.content.includes('\0')) throw new NetError('binary_file', 'This file has no text preview.')
    return { kind: 'text', content: file.content }
  }

  /**
   * A picture read piece by piece from the start, each piece checked against the first (the same size, change time
   * and type), so a file rewritten while it is read never shows as two halves.
   */
  private async picture(threadId: string, path: string): Promise<WorkspacePreview> {
    let whole: Uint8Array | undefined
    let first: { size: number; mtimeMs: number; mimeType: string } | undefined
    let received = 0
    for (;;) {
      const piece = await routedRead(this.link, 'files.readAsset', { threadId, path, offset: received, length: IMAGE_PIECE })
      const { size, mtimeMs, mimeType, offset, data } = piece
      if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || typeof mtimeMs !== 'number' || typeof mimeType !== 'string' || typeof data !== 'string') return bad('files.readAsset')
      if (size > IMAGE_CAP) throw new NetError('too_large', 'This picture is too large to show here.')
      // Never SVG, which can carry scripts.
      if (!mimeType.startsWith('image/') || mimeType.includes('svg')) throw new NetError('not_an_image', 'This file has no preview.')
      first ??= { size, mtimeMs, mimeType }
      whole ??= new Uint8Array(size)
      if (offset !== received || size !== first.size || mtimeMs !== first.mtimeMs || mimeType !== first.mimeType) {
        throw new NetError('conflict', 'The file changed while it was read.')
      }
      let bytes: Uint8Array
      try {
        bytes = decodeBase64(data)
      } catch {
        return bad('files.readAsset')
      }
      if (bytes.length !== Math.min(IMAGE_PIECE, size - received)) return bad('files.readAsset')
      whole.set(bytes, received)
      received += bytes.length
      if (received === size) return { kind: 'image', mimeType, bytes: whole }
    }
  }
}
