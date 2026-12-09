// Files sent with a thread message, beside its pictures: documents, archives, code, short videos. The computer takes
// them as the routed send's `files` value (`orchestrator.send` version 11, `queue.enqueue` version 4; videos from
// versions 12 and 5), each `{ name, data }` with its bytes as base64, staged ahead of the call like pictures. It checks
// each file's type by its name and its first bytes, writes it to the thread's attachment folder and names it in the
// message's `[Attached files: …]` line (desktop `src/shared/bridge/threadFiles.ts`). `net.info` says what it takes.
import { NetError } from '../net/errors'

/** The row versions that added `files`. */
export const THREAD_FILES_SINCE = { 'orchestrator.send': 11, 'queue.enqueue': 4 } as const
/** The row versions from which `files` may hold videos. */
export const THREAD_VIDEO_FILES_SINCE = { 'orchestrator.send': 12, 'queue.enqueue': 5 } as const
/** Files in one message, when the computer does not say. */
export const THREAD_FILES_MAX = 10
/** Bytes of all of one message's files together, when the computer does not say. */
export const THREAD_FILES_MAX_BYTES = 18 * 1024 * 1024
/** The longest file name the computer takes. */
export const THREAD_FILE_NAME_MAX = 255
/** Extensions the computer takes as videos. */
export const THREAD_VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['mp4', 'm4v', 'mov', 'webm', 'ogv'])

/** What a message to a thread on this computer may carry besides pictures. */
export interface ThreadFilesSupport {
  /** Documents and other files. */
  files: boolean
  /** Videos among them. */
  videos: boolean
  /** Files in one message. */
  maxFiles: number
  /** Bytes of one message's files together. */
  maxBytes: number
  /** The extensions taken, lower case and without the dot; undefined when the computer did not say, or takes any. */
  extensions?: ReadonlySet<string>
}

/** A computer that takes no files: an older Mousse, or a link that cannot send values ahead. */
export const NO_THREAD_FILES: ThreadFilesSupport = { files: false, videos: false, maxFiles: THREAD_FILES_MAX, maxBytes: THREAD_FILES_MAX_BYTES }

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** What `net.info` says a thread message may carry; `canStage` is whether this link sends values ahead (an engine link). */
export function threadFilesSupportOf(info: unknown, canStage: boolean): ThreadFilesSupport {
  if (!canStage || !isObject(info)) return NO_THREAD_FILES
  const routed = isObject(info.routed) ? info.routed : {}
  const from = (since: Readonly<Record<string, number>>) =>
    Object.entries(since).every(([method, version]) => typeof routed[method] === 'number' && (routed[method] as number) >= version)
  const files = from(THREAD_FILES_SINCE) && typeof routed['send.open'] === 'number'
  if (!files) return NO_THREAD_FILES
  const said = isObject(info.threadFiles) ? info.threadFiles : {}
  const count = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback)
  const listed = Array.isArray(said.extensions)
    ? new Set(said.extensions.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.toLowerCase()))
    : undefined
  // `*` among them: any type (a computer that takes any file as a plain attachment).
  const extensions = listed?.has('*') ? undefined : listed
  return {
    files: true,
    videos: from(THREAD_VIDEO_FILES_SINCE),
    maxFiles: count(said.maxFiles, THREAD_FILES_MAX),
    maxBytes: count(said.maxBytes, THREAD_FILES_MAX_BYTES),
    ...(extensions?.size ? { extensions } : {}),
  }
}

/** A file name's extension, lower case, or '' when it has none (as the computer reads it). */
export function threadFileExtension(name: string): string {
  return /\.([a-z0-9]+)$/i.exec(name.trim())?.[1]?.toLowerCase() ?? ''
}

export function isThreadVideoName(name: string): boolean {
  return THREAD_VIDEO_EXTENSIONS.has(threadFileExtension(name))
}

/** A file as the routed send carries it. */
export interface ThreadFileValue {
  name: string
  data: string
}

/** A file's bytes as base64: the platform's reader where there is one, else in pieces. */
async function readBase64(file: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const url = String(reader.result)
        const comma = url.indexOf(',')
        resolve(comma < 0 ? '' : url.slice(comma + 1))
      }
      reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'))
      reader.readAsDataURL(file)
    })
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  // A multiple of 3, so each piece's base64 joins the next without padding in between.
  const PIECE = 0x3000 * 3
  const parts: string[] = []
  for (let at = 0; at < bytes.length; at += PIECE) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(at, at + PIECE))))
  }
  return parts.join('')
}

/** The files as the routed send's `files` value, each read whole. */
export async function threadFileValues(files: readonly File[]): Promise<ThreadFileValue[]> {
  const values: ThreadFileValue[] = []
  for (const file of files) {
    const name = (file.name || 'file').slice(-THREAD_FILE_NAME_MAX)
    let data: string
    try {
      data = await readBase64(file)
    } catch {
      throw new Error(`${name} could not be read on this phone.`)
    }
    values.push({ name, data })
  }
  return values
}

/**
 * Checks a message's files against what the computer takes, before any byte is read or sent: files at all, videos
 * among them, and their number and size together. Pictures are not counted: they go as `images`, with their own limits.
 */
export function checkThreadFiles(files: readonly File[], support: ThreadFilesSupport): void {
  if (!files.length) return
  if (!support.files) throw new NetError('upgrade_required', 'Update Mousse on this computer to send files from the phone.')
  if (!support.videos && files.some((file) => isThreadVideoName(file.name)))
    throw new NetError('upgrade_required', 'Update Mousse on this computer to send videos from the phone.')
  if (files.length > support.maxFiles) throw new Error(`Up to ${support.maxFiles} files per message.`)
  const total = files.reduce((sum, file) => sum + file.size, 0)
  if (total > support.maxBytes) throw new Error(`A message takes up to ${Math.round(support.maxBytes / 1024 / 1024)} MB of files.`)
}

/** A file the computer refused: which one, and why in its words. */
export interface FileRefusal {
  file: string
  message: string
}

/** The file a send's refusal names (`file_unsupported`, `file_too_large`), if it names one. */
export function fileRefusalOf(error: unknown): FileRefusal | undefined {
  if (!(error instanceof NetError)) return undefined
  if (error.code !== 'file_unsupported' && error.code !== 'file_too_large') return undefined
  const file = typeof error.details?.file === 'string' ? error.details.file : undefined
  return file ? { file, message: error.message } : undefined
}

/** What the computer answered when it took a message: the run it started, or the queued message as it keeps it. */
export interface SendReceipt {
  /** The run a sent message started: its message in the thread carries it as `turnId`. */
  runId?: string
  /** A queued message's text as the computer keeps it, with the `[Attached files: …]` line naming where its files went. */
  content?: string
}

/** Failures after a message went out that leave open whether the computer took it: the connection, not a refusal. */
const UNCERTAIN_CODES = new Set(['peer_offline', 'route_unreachable', 'deadline_exceeded', 'outcome_uncertain', 'internal', 'unavailable', 'offline', 'cancelled'])
const UNCERTAIN = Symbol('uncertain send')

/** Marks a failure of a message already sent off, unless the computer refused it: it may have arrived. */
export function sendFailure(error: unknown): unknown {
  const uncertain = error instanceof NetError ? UNCERTAIN_CODES.has(error.code) : error instanceof Error
  return uncertain ? Object.assign(error as Error, { [UNCERTAIN]: true }) : error
}

/** Whether a send failed in a way that leaves open whether the computer took the message. */
export function isUncertainSend(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as Record<symbol, unknown>)[UNCERTAIN] === true
}
