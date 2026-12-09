import { isVideoName } from '../components/AttachmentTile'

/** A file picked or pasted into a composer that is sent as it is (a bot chat's file, a thread's video or document). */
export interface PendingFile {
  id: string
  file: File
  /** The file's name, or "file" when the platform gave none. */
  name: string
  /** How it shows: a picture's thumbnail, a video's frame, or a file's icon and name. The type decides nothing else. */
  kind: 'picture' | 'video' | 'file'
  /** An object URL for an image's thumbnail; revoke it with `releaseFile` when the file leaves the composer. */
  preview?: string
  /** A video's poster frame (a small JPEG `data:` URL) and length, once read. */
  poster?: string
  durationMs?: number
  /** Why the computer refused this file when the message was sent, in its words; the draft keeps it until removed. */
  refusal?: string
}

/** Image types a thumbnail is drawn for. */
const PREVIEWABLE = /^image\/(png|jpeg|gif|webp|bmp)$/

/** Extensions a video's type is guessed from when the picker gave none. */
const VIDEO_TYPES: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg', '3gp': 'video/3gpp', mkv: 'video/x-matroska' }
const EXTENSION_OF_TYPE: Record<string, string> = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/ogg': 'ogv', 'video/x-m4v': 'm4v' }

/** Whether a file shows as a video: by its type, or by its name when the picker gave no type. */
export function isVideoFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type.startsWith('video/') || isVideoName(file.name) || /\.(3gp|mkv)$/i.test(file.name)
}

/**
 * The name a file is sent under: as picked, with the extension its type says when it has none (some pickers name a
 * recorded video "video" or by a number), so the computer knows what it is.
 */
export function sendableName(file: Pick<File, 'name' | 'type'>): string {
  const name = file.name.trim() || 'file'
  if (/\.[a-z0-9]{1,8}$/i.test(name)) return name
  const extension = EXTENSION_OF_TYPE[file.type]
  return extension ? `${name}.${extension}` : name
}

export function pendingFile(file: File): PendingFile {
  const preview = PREVIEWABLE.test(file.type) && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined
  const kind = preview ? 'picture' : isVideoFile(file) ? 'video' : 'file'
  return {
    id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    file,
    name: file.name || 'file',
    kind,
    ...(preview ? { preview } : {}),
  }
}

/** The video type a file is played as, for drawing its poster frame. */
export function videoTypeOf(file: Pick<File, 'name' | 'type'>): string | undefined {
  if (file.type.startsWith('video/')) return file.type
  return VIDEO_TYPES[/\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '']
}

export function releaseFile(file: PendingFile): void {
  if (file.preview && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(file.preview)
}
