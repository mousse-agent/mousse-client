// Keeps sends with pictures or files going while the app is in the background. Android freezes an app soon after it
// leaves the screen, which stopped a send midway until the person came back; while something goes up, the app runs a
// foreground service with a "Sending" notification instead (MousseUploadService on Android), and its engine keeps
// its connections as on screen.
//
// What counts: every send that reports its bytes (`uploadProgress`), and every hold (`holdUpload`) of a send that
// waits to be tried again, such as an outbox item with files while the link comes back. A hold can be of something else
// that must not stop midway, such as a pull request on its way: it brings its own `words`.
import { Capacitor, registerPlugin } from '@capacitor/core'
import { subscribeUploads, uploadsNow } from './uploadProgress'

/** What the notification shows. */
export interface UploadSummary {
  /** Messages on their way. */
  count: number
  /** Bytes the computer holds of them so far, and of all of them; total 0 while none is going up (waiting). */
  sent: number
  total: number
  /** What the notification says when no message is on its way. */
  words?: HoldWords
}

export interface HoldWords { title: string; text: string }

export interface UploadKeepAliveSink {
  /** Asks once for leave to show the notification (Android 13+). */
  prepare(): void
  show(summary: UploadSummary): void
  hide(): void
}

/** How long the notification stays after the last send ended, so a retry right after a drop keeps it. */
export const KEEP_ALIVE_LINGER_MS = 3_000
/** At most this often the notification is updated while bytes go up. */
export const KEEP_ALIVE_UPDATE_MS = 1_000

interface UploadsPlugin {
  prepare(): Promise<void>
  show(options: UploadSummary): Promise<{ shown: boolean }>
  hide(): Promise<void>
}

const PREPARED_KEY = 'mousse.uploads.notificationsAsked'

function nativeSink(): UploadKeepAliveSink | undefined {
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('MousseUploads')) return undefined
  const plugin = registerPlugin<UploadsPlugin>('MousseUploads')
  return {
    prepare: () => {
      try {
        if (localStorage.getItem(PREPARED_KEY)) return
        localStorage.setItem(PREPARED_KEY, '1')
      } catch {
        return
      }
      void plugin.prepare().catch(() => undefined)
    },
    show: (summary) => void plugin.show(summary).catch(() => undefined),
    hide: () => void plugin.hide().catch(() => undefined),
  }
}

const holds = new Map<string, number>()
const holdWords = new Map<string, HoldWords>()
const holdListeners = new Set<() => void>()

/**
 * Keeps the app going for the send `key` while it waits to be tried again (no bytes go up meanwhile). Returns the
 * release; holds of the same key count once. `words`: it is no message, and the notification says this instead.
 */
export function holdUpload(key: string, words?: HoldWords): () => void {
  holds.set(key, (holds.get(key) ?? 0) + 1)
  if (words) holdWords.set(key, words)
  for (const listener of [...holdListeners]) listener()
  let released = false
  return () => {
    if (released) return
    released = true
    const left = (holds.get(key) ?? 1) - 1
    if (left > 0) holds.set(key, left)
    else {
      holds.delete(key)
      holdWords.delete(key)
    }
    for (const listener of [...holdListeners]) listener()
  }
}

/** What goes up now and what waits, together. */
export function uploadSummary(): UploadSummary {
  const keys = new Set([...holds.keys()].filter((key) => !holdWords.has(key)))
  let sent = 0
  let total = 0
  for (const [key, value] of uploadsNow()) {
    keys.add(key)
    sent += value.sent
    total += value.total
  }
  const [words] = holdWords.values()
  return keys.size || !words ? { count: keys.size, sent, total } : { count: 1, sent: 0, total: 0, words }
}

/**
 * Follows the sends and shows, updates and hides the notification. Returns the stop. `sink` is the app's own on
 * Android, and nothing elsewhere (where there is nothing to keep alive).
 */
export function startUploadKeepAlive(sink: UploadKeepAliveSink | undefined = nativeSink()): () => void {
  if (!sink) return () => undefined
  let shown = false
  let prepared = false
  let lastShown = 0
  let lastKey = ''
  let update: ReturnType<typeof setTimeout> | undefined
  let linger: ReturnType<typeof setTimeout> | undefined
  const push = () => {
    update = undefined
    const summary = uploadSummary()
    if (!summary.count) return
    const key = `${summary.count}:${summary.sent}:${summary.total}:${summary.words?.title ?? ''}`
    if (shown && key === lastKey) return
    // Asked for with a message only: the app is kept going without it, and only the notification stays hidden.
    if (!prepared && !summary.words) sink.prepare()
    prepared ||= !summary.words
    shown = true
    lastKey = key
    lastShown = Date.now()
    sink.show(summary)
  }
  const changed = () => {
    if (uploadSummary().count) {
      clearTimeout(linger)
      linger = undefined
      if (update) return
      const wait = shown ? Math.max(0, lastShown + KEEP_ALIVE_UPDATE_MS - Date.now()) : 0
      if (wait === 0) push()
      else update = setTimeout(push, wait)
      return
    }
    if (!shown || linger) return
    linger = setTimeout(() => {
      linger = undefined
      if (uploadSummary().count) return
      clearTimeout(update)
      update = undefined
      shown = false
      prepared = false
      lastKey = ''
      sink.hide()
    }, KEEP_ALIVE_LINGER_MS)
  }
  const unsubscribe = subscribeUploads(changed)
  holdListeners.add(changed)
  changed()
  return () => {
    unsubscribe()
    holdListeners.delete(changed)
    clearTimeout(update)
    clearTimeout(linger)
    if (shown) sink.hide()
  }
}

/** Forgets every hold; tests start clean. */
export function resetUploadHolds(): void {
  holds.clear()
  holdWords.clear()
}
