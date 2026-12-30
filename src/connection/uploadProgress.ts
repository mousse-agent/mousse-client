// How far the files of a message on its way have gone up, by the message's key (a bot message's `clientRequestId`).
// The send reports it as each part reaches the computer; the chat reads it to draw the progress ring on the message's
// pictures while they go up. Kept in memory only, and dropped when the send ends either way.

export interface UploadProgress {
  /** Bytes the computer holds so far. */
  sent: number
  /** Bytes of all the message's files together. */
  total: number
}

const progress = new Map<string, UploadProgress>()
const listeners = new Set<() => void>()

const changed = () => { for (const listener of [...listeners]) listener() }

/** Notes that `sent` of `total` bytes of the message `key` reached the computer. */
export function reportUpload(key: string, sent: number, total: number): void {
  const now = progress.get(key)
  const next = { sent: Math.max(0, Math.min(sent, total)), total: Math.max(0, total) }
  if (now && now.sent === next.sent && now.total === next.total) return
  progress.set(key, next)
  changed()
}

/** Messages whose send started in this run of the app, newest last: a retry shows no 0 before the computer answers. */
const started = new Set<string>()
const STARTED_KEPT = 500

/**
 * The send of `key` starts: the first try shows at 0 at once. A retry shows nothing until the computer says what it
 * holds, so its progress goes on from there instead of falling back to 0 first.
 */
export function startUpload(key: string, total: number): void {
  if (started.has(key)) return
  started.add(key)
  if (started.size > STARTED_KEPT) started.delete(started.values().next().value!)
  reportUpload(key, 0, total)
}

/** The send of `key` ended (sent or not): nothing is going up for it now. */
export function endUpload(key: string): void {
  if (progress.delete(key)) changed()
}

export function uploadProgress(key: string): UploadProgress | undefined {
  return progress.get(key)
}

/** Every send going up now, by its key. */
export function uploadsNow(): ReadonlyMap<string, UploadProgress> {
  return progress
}

/** Keep the first fraction distinct from preparation, then update only at whole percentages. */
export function uploadPercent(value: UploadProgress | undefined): number | undefined {
  if (!value?.sent || !value.total) return undefined
  const percent = (value.sent / value.total) * 100
  return percent < 1 ? percent : Math.min(100, Math.floor(percent))
}

/**
 * Where a message's files are: `preparing` while the phone reads them, before the computer has their first bytes (a
 * large video is read whole first), then the percent it holds. Undefined while no send of `key` runs.
 */
export function uploadStep(key: string): number | 'preparing' | undefined {
  const now = progress.get(key)
  return now && (uploadPercent(now) ?? 'preparing')
}

export function subscribeUploads(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Forgets everything; tests start clean. */
export function resetUploads(): void {
  progress.clear()
  started.clear()
}
