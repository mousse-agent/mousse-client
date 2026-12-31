// One attachment as an 88 px tile, the same in the composer's row and in a sent message's row: a picture is its
// thumbnail; a video is its poster frame (or a film glyph) with a play mark and its length; any other file is its type
// icon and a short name that keeps its extension, cut to two lines, with its size where it is known. A tap opens it; in
// the composer Remove is a small accent circle on the tile's corner.
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react'
import Doc01Icon from '@hugeicons/core-free-icons/Doc01Icon'
import File02Icon from '@hugeicons/core-free-icons/File02Icon'
import Pdf01Icon from '@hugeicons/core-free-icons/Pdf01Icon'
import Video01Icon from '@hugeicons/core-free-icons/Video01Icon'
import { fileIconOf } from '../timeline/ReplyFiles'
import { extensionOf, fileSizeText } from '../lib/replyFiles'
import type { ReactNode } from 'react'
import { X } from './icons'
import './attachmentTile.css'

export type AttachmentTileKind = 'picture' | 'video' | 'file'

/** Extensions a thread's computer takes as videos (`ROUTED_VIDEO_FILES_SINCE` on the desktop). */
export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['mp4', 'm4v', 'mov', 'webm', 'ogv'])

/** Whether a file of this name is shown and sent as a video. */
export function isVideoName(name: string): boolean {
  return VIDEO_EXTENSIONS.has(extensionOf(name))
}

const DOCUMENTS = new Set(['doc', 'docx', 'odt', 'rtf', 'pages', 'epub'])
const TEXT = new Set(['txt', 'text', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'xml', 'log', 'ini', 'sql', 'html', 'htm', 'css'])

/** The icon of a file tile, by the file's name. */
export function attachmentIconOf(name: string): IconSvgElement {
  const extension = extensionOf(name)
  if (extension === 'pdf') return Pdf01Icon
  if (DOCUMENTS.has(extension)) return Doc01Icon
  if (TEXT.has(extension)) return File02Icon
  return fileIconOf({ name, type: 'other' })
}

/** A long name cut in the middle, keeping its start and its type, to fit two lines of a tile: "2026-12-…v3).docx". */
export function shortName(name: string, max = 18): string {
  if (name.length <= max) return name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : ''
  const base = extension ? name.slice(0, dot) : name
  const keep = Math.max(4, max - extension.length - 1)
  const head = Math.ceil(keep * 0.62)
  const tail = keep - head
  return `${base.slice(0, head).trimEnd()}…${tail ? base.slice(-tail).trimStart() : ''}${extension}`
}

/** A video's length as m:ss (or h:mm:ss). */
export function durationText(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

export interface AttachmentTileProps {
  kind: AttachmentTileKind
  name: string
  /** A picture's thumbnail, or a video's poster frame. */
  src?: string
  /** A video's length. */
  durationMs?: number
  /** Bytes, shown on a file tile when given. */
  size?: number
  /** The composer's Remove on the tile's corner. */
  onRemove?(): void
  /** A tap on the tile, which opens the attachment. */
  onOpen?(): void
  /** Opening is under way: a spinner over the tile. */
  busy?: boolean
  /** The computer refused it: the tile is marked, and the note in the composer says why. */
  refused?: boolean
  /** Over it, while it is on its way (`UploadMark`). */
  mark?: ReactNode
}

function PlayMark() {
  return (
    <span className="m-tile__play" aria-hidden="true">
      <svg viewBox="0 0 24 24"><path d="M7 4.8v14.4a1 1 0 0 0 1.52.85l11.2-7.2a1 1 0 0 0 0-1.7L8.52 3.95A1 1 0 0 0 7 4.8z" fill="currentColor" /></svg>
    </span>
  )
}

export function AttachmentTile({ kind, name, src, durationMs, size, onRemove, onOpen, busy, refused, mark }: AttachmentTileProps) {
  // What a screen reader hears: the name, and for a video its length, for a file its size.
  const spoken = [name, refused ? 'not sent' : undefined, kind === 'video' ? 'video' : undefined, kind === 'video' && durationMs ? durationText(durationMs) : undefined, kind === 'file' && size !== undefined ? fileSizeText(size) : undefined].filter(Boolean).join(', ')
  const body = (
    <>
      {kind === 'picture' && (src ? <img className="m-tile__media" src={src} alt={name} /> : <span className="m-tile__glyph"><HugeiconsIcon icon={attachmentIconOf(name)} size={22} strokeWidth={1.5} aria-hidden /></span>)}
      {kind === 'video' && (
        <>
          {src ? <img className="m-tile__media" src={src} alt="" /> : <span className="m-tile__glyph"><HugeiconsIcon icon={Video01Icon} size={22} strokeWidth={1.5} aria-hidden /></span>}
          <PlayMark />
          {durationMs !== undefined && durationMs > 0 && <span className="m-tile__duration" aria-hidden="true">{durationText(durationMs)}</span>}
        </>
      )}
      {kind === 'file' && (
        <>
          <span className="m-tile__icon"><HugeiconsIcon icon={attachmentIconOf(name)} size={17} strokeWidth={1.5} aria-hidden /></span>
          <span className="m-tile__text">
            <span className="m-tile__name" aria-hidden="true">{shortName(name)}</span>
            {size !== undefined && <span className="m-tile__size" aria-hidden="true">{fileSizeText(size)}</span>}
          </span>
        </>
      )}
      {busy && <span className="m-tile__busy" aria-hidden="true" />}
      {/* Beside Remove, opening is a button of its own over the tile: under the upload's mark, whose Retry stays on top. */}
      {onRemove && onOpen && <button type="button" className="m-tile__open" aria-label={`Open ${spoken}`} onClick={onOpen} />}
      {mark}
      {refused && <span className="m-tile__refused" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 8v5M12 16.5h.01" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg></span>}
    </>
  )
  if (onOpen && !onRemove) {
    return (
      <button type="button" className={`m-tile m-tile--${kind}`} title={name} aria-label={`Open ${spoken}`} aria-busy={busy || undefined} onClick={onOpen}>
        {body}
      </button>
    )
  }
  return (
    // A picture is named by its thumbnail's alt text.
    <span className={`m-tile m-tile--${kind}`} data-refused={refused || undefined} title={name} role={kind === 'picture' ? undefined : 'group'} aria-label={kind === 'picture' ? undefined : spoken}>
      {body}
      {onRemove && <button type="button" className="m-tile__remove" aria-label={`Remove ${name}`} onClick={onRemove}><X size={14} /></button>}
    </span>
  )
}
