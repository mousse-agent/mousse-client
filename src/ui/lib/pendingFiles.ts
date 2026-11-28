/** A file picked or pasted into a composer that sends files as they are (a bot chat), before it is sent. */
export interface PendingFile {
  id: string
  file: File
  /** The file's name, or "file" when the platform gave none. */
  name: string
  /** An object URL for an image's thumbnail; revoke it with `releaseFile` when the file leaves the composer. */
  preview?: string
}

/** Image types a thumbnail is drawn for. */
const PREVIEWABLE = /^image\/(png|jpeg|gif|webp|bmp)$/

export function pendingFile(file: File): PendingFile {
  const preview = PREVIEWABLE.test(file.type) && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined
  return {
    id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    file,
    name: file.name || 'file',
    ...(preview ? { preview } : {}),
  }
}

export function releaseFile(file: PendingFile): void {
  if (file.preview && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(file.preview)
}
