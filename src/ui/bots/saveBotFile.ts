// Hands a file read from a bot's files folder to the phone. In the app (Android, iOS) it is written to the app's
// cache with @capacitor/filesystem and offered with the system share sheet (@capacitor/share), so the owner can save
// it to Files or send it to an app; success is reported only once the share sheet is done. On the web it uses the
// browser's share sheet for files when there is one, otherwise starts a download, which the page can't confirm.
import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import type { BotFile } from '../../connection/bots'

/** `shared`: the share sheet finished; `download`: a browser download started (not confirmed); `cancelled`: closed. */
export type BotFileSaveResult = 'shared' | 'download' | 'cancelled'

/** The cache folder the app writes shared files to; emptied before each new file. */
export const BOT_FILES_CACHE = 'bot-files'

/** A file name safe to save under: no folders, no control characters. */
// eslint-disable-next-line no-control-regex
export const savedName = (name: string): string => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'file'

function base64Of(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(binary)
}

const cancelled = (error: unknown) => /cancel/i.test(error instanceof Error ? error.message : String(error))

async function clearCache(): Promise<void> {
  try {
    await Filesystem.rmdir({ path: BOT_FILES_CACHE, directory: Directory.Cache, recursive: true })
  } catch {
    // Nothing there yet.
  }
}

async function saveNative(fileName: string, file: BotFile): Promise<BotFileSaveResult> {
  // A file shared earlier is left until now: the app it went to may still be reading it after the sheet closed.
  await clearCache()
  const path = `${BOT_FILES_CACHE}/${crypto.randomUUID()}/${fileName}`
  const written = await Filesystem.writeFile({ path, data: base64Of(file.bytes), directory: Directory.Cache, recursive: true })
  try {
    await Share.share({ title: fileName, files: [written.uri] })
    return 'shared'
  } catch (error) {
    await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => undefined)
    if (cancelled(error)) return 'cancelled'
    throw new Error('This file couldn’t be shared on this phone.')
  }
}

async function saveWeb(fileName: string, file: BotFile, type: string): Promise<BotFileSaveResult> {
  const blob = new Blob([file.bytes as BlobPart], { type })
  if (typeof File === 'function' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
    const shared = new File([blob], fileName, { type })
    if (navigator.canShare({ files: [shared] })) {
      try {
        await navigator.share({ files: [shared], title: fileName })
        return 'shared'
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
        // Sharing failed for another reason: fall back to a download.
      }
    }
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
  return 'download'
}

export function saveBotFile(name: string, file: BotFile): Promise<BotFileSaveResult> {
  const fileName = savedName(name)
  return Capacitor.isNativePlatform() ? saveNative(fileName, file) : saveWeb(fileName, file, file.mime || 'application/octet-stream')
}
