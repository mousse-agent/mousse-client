// The attached file open in the app (components/FileViewer.tsx), whichever card it was tapped on: a reply's file, one a
// person sent, or one of a bot's. `showFileHere` takes the kinds the app can show by itself; for anything else (an
// .apk, a .zip, an Office file, a web page) it answers false and the caller hands the file to the phone's own app.
import { useSyncExternalStore } from 'react'
import { fileKindOf, hasCodeName, type FileKind } from './fileKinds'
import { extensionOf, type ReplyFileLoad } from './replyFiles'

export type ReadyFile = Extract<ReplyFileLoad, { step: 'ready' }>
export type ShownKind = FileKind | 'pdf' | 'audio' | 'video'
export interface OpenedFile {
  name: string
  file: ReadyFile
  kind: ShownKind
  /** The Group's channel somebody sent it to: it goes when that may no longer be read, and loads nothing from the web. */
  channel?: string
}

/** A text file is drawn whole, so a longer one (a big log) is left to the phone's own app. */
export const SHOWN_TEXT_BYTES = 1024 * 1024
/** pdf.js holds the whole PDF in memory. */
export const SHOWN_PDF_BYTES = 50 * 1024 * 1024

const TEXT = new Set(['', 'txt', 'log', 'csv', 'tsv', 'ini', 'conf', 'cfg', 'env', 'properties', 'diff', 'patch', 'gradle', 'lock', 'tex', 'srt'])
/** Pages: they need their scripts, which only a browser runs. */
const PAGE = new Set(['html', 'htm', 'xhtml'])

/** How the app shows the file, or undefined when it can't. */
export function shownKindOf(name: string, file: Pick<ReadyFile, 'size' | 'mimeType'>): ShownKind | undefined {
  const { mimeType, size } = file
  const extension = extensionOf(name)
  if (mimeType === 'application/pdf') return size <= SHOWN_PDF_BYTES ? 'pdf' : undefined
  // Matroska is the one video type here no WebView plays.
  if (mimeType.startsWith('video/')) return mimeType === 'video/x-matroska' ? undefined : 'video'
  if (mimeType.startsWith('audio/')) return 'audio'
  if (PAGE.has(extension)) return undefined
  const kind = fileKindOf(name)
  if (kind === 'image' || (mimeType.startsWith('image/') && kind !== 'svg')) return 'image'
  const text = kind !== 'text' || mimeType.startsWith('text/') || TEXT.has(extension) || hasCodeName(name)
  return text && size <= SHOWN_TEXT_BYTES ? kind : undefined
}

let opened: OpenedFile | undefined
const listeners = new Set<() => void>()

function set(next: OpenedFile | undefined): void {
  opened = next
  for (const listener of [...listeners]) listener()
}

/** Shows a fetched file over the app; false when it is of a kind the app can't show. */
export function showFileHere(name: string, file: ReadyFile, channel?: string): boolean {
  const kind = shownKindOf(name, file)
  if (!kind) return false
  set({ name, file, kind, ...(channel === undefined ? {} : { channel }) })
  return true
}

export const closeOpenedFile = (): void => set(undefined)

/** Closes a file of the channels `gone` names. */
export function closeFileOf(gone: (channel: string) => boolean): void {
  if (opened?.channel !== undefined && gone(opened.channel)) set(undefined)
}

/** Hears each change of the file shown. */
export function subscribeOpenedFile(listener: (opened: OpenedFile | undefined) => void): () => void {
  const hear = () => listener(opened)
  listeners.add(hear)
  return () => { listeners.delete(hear) }
}

export function useOpenedFile(): OpenedFile | undefined {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, () => opened)
}
