// What each file of a bot chat message shows as, and which of them show at all. A file is previewed by its kind (a
// picture, an animated GIF, a video, a sound, a PDF), any other kind is a chip with its type icon and size; HTML and SVG
// are never previewed. One preview per file: a message lists each place in the bot's files folder once, a picture its
// words already show (`![..](path)`) is not shown again among its files, and a file an earlier loaded message already
// shows is a "Same file as above" link to it instead of a second preview.
import { useEffect, useState } from 'react'
import { isBotsUnsupported, type BotChatFile, type BotChatMessage, type BotFileInfo, type ComputerBots } from '../../connection/bots'
import { extensionOf } from '../lib/replyFiles'
import { botImageSource } from './BotImages'

export type BotFileKind = 'image' | 'gif' | 'video' | 'audio' | 'pdf' | 'other'

const VIDEO = new Set(['mp4', 'webm', 'mov', 'm4v'])
const AUDIO = new Set(['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac'])
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'webp'])

/** The kind of preview a file gets, by its name (and the type its message names, which never widens it). */
export function botFileKind(file: Pick<BotChatFile, 'name' | 'mime'>): BotFileKind {
  const extension = extensionOf(file.name.trim())
  const mime = file.mime?.toLowerCase() ?? ''
  // Never previewed, whatever the name says: a page or a drawing that could run script.
  if (/html|svg|xml/.test(mime)) return 'other'
  if (extension === 'gif') return 'gif'
  if (IMAGE.has(extension)) return 'image'
  if (VIDEO.has(extension)) return 'video'
  if (AUDIO.has(extension)) return 'audio'
  if (extension === 'pdf') return 'pdf'
  return 'other'
}

/** Places in the bot's files folder that the words of a message show as pictures (`![..](path)`). */
export function inlinePicturePaths(text: string, botId: string): Set<string> {
  const found = new Set<string>()
  // Code shows `![..](path)` as it is, drawing no picture: a file named there still shows among the files.
  const prose = text.replace(/(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(?:\n\2[^\n]*(?=\n|$)|$)/g, '$1').replace(/(`+)[\s\S]*?\1/g, '')
  for (const match of prose.matchAll(/!\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const source = botImageSource(match[1], botId)
    if (source.kind === 'file') found.add(source.ref)
  }
  return found
}

/** A message's file with its place among all of them (as the computer counts them, for `bots.chat.attachment`). */
export interface ShownFile {
  file: BotChatFile
  index: number
}

/**
 * The files of a message to show: each place in the bot's files folder once, and none its words already show as a
 * picture. Files with no place there (the computer keeps them elsewhere) are kept as they are.
 */
export function shownFiles(files: readonly BotChatFile[], text: string, botId: string): ShownFile[] {
  const inline = text ? inlinePicturePaths(text, botId) : new Set<string>()
  const seen = new Set<string>()
  const shown: ShownFile[] = []
  files.forEach((file, index) => {
    if (file.path) {
      if (seen.has(file.path) || inline.has(file.path)) return
      seen.add(file.path)
    }
    shown.push({ file, index })
  })
  return shown
}

/**
 * For each loaded message, the files an earlier loaded message already shows, by place: the later one links to the
 * first (`messageId`) that shows it. Both read the file at that place as it is now, so they show the same file. The
 * owner's files are their own sends, never linked.
 *
 * `decided` keeps what each message showed once it was worked out, so loading older messages never turns a preview on
 * screen into a link; a link whose message is no longer loaded shows the preview again.
 */
export function earlierFiles(
  messages: readonly Pick<BotChatMessage, 'id' | 'author' | 'attachments'>[],
  decided: Map<string, Map<string, string | null>> = new Map(),
): Map<string, Map<string, string>> {
  const loaded = new Set(messages.map((message) => message.id))
  const first = new Map<string, string>()
  const repeats = new Map<string, Map<string, string>>()
  for (const message of messages) {
    if (message.author !== 'bot') continue
    let mine = decided.get(message.id)
    const links = new Map<string, string>()
    for (const file of message.attachments ?? []) {
      const path = file.path
      if (!path || links.has(path)) continue
      if (!mine) decided.set(message.id, (mine = new Map()))
      // null: this message shows the file itself.
      let earlier = mine.get(path)
      if (earlier === undefined) {
        earlier = first.get(path) ?? null
        mine.set(path, earlier)
      }
      if (earlier !== null && earlier !== message.id && loaded.has(earlier)) links.set(path, earlier)
      else if (!first.has(path)) first.set(path, message.id)
    }
    if (links.size) repeats.set(message.id, links)
  }
  return repeats
}

/** The anchor a file's preview carries, so a later "Same file as above" can find it. */
export const fileAnchor = (messageId: string, path: string): string => `${messageId}\n${path}`

// ---- What a file is, from its first page ----

/**
 * A kept copy's media cache key with the file's size and first-page hash when known: a file written again at its place
 * is read again, never the old copy opened for it.
 */
export const versionedKey = (key: string, info?: BotFileInfo): string => (info?.head ? `${key}\n${info.size ?? '?'}\n${info.head}` : key)

const infos = new Map<string, Promise<BotFileInfo>>()
/** What each file was when last read: shown at once, and read again once per chat opening (`refreshBotFileInfo`). */
const known = new Map<string, BotFileInfo>()
/** Files read since their chat last opened: what `known` says of them is current. */
const fresh = new Set<string>()
/** Computers that can't tell a file's size: their chips show the name alone. */
const noInfo = new WeakSet<ComputerBots>()
const computerKeys = new WeakMap<ComputerBots, number>()
let nextComputer = 0
const infoKey = (bots: ComputerBots, botId: string, path: string) => {
  let id = computerKeys.get(bots)
  if (id === undefined) computerKeys.set(bots, (id = nextComputer++))
  return `${id}\n${botId}\n${path}`
}
const MAX_KNOWN = 500

/** Reads what a file is (one page of it) once per chat opening, shared by every preview of it. */
export function botFileInfo(bots: ComputerBots, botId: string, path: string): Promise<BotFileInfo> | undefined {
  if (!bots.fileInfo || noInfo.has(bots)) return undefined
  const key = infoKey(bots, botId, path)
  let read = infos.get(key)
  if (!read) {
    read = bots.fileInfo(botId, path)
    infos.set(key, read)
    read.then((info) => {
      known.delete(key)
      known.set(key, info)
      fresh.add(key)
      for (const oldest of known.keys()) {
        if (known.size <= MAX_KNOWN) break
        known.delete(oldest)
        fresh.delete(oldest)
      }
    }, (error: unknown) => {
      infos.delete(key)
      if (isBotsUnsupported(error)) noInfo.add(bots)
    })
  }
  return read
}

/**
 * A bot's chat opened: what its files are is read again as they come near the screen (a file may have been written
 * again at its place since), showing what was known meanwhile.
 */
export function refreshBotFileInfo(botId: string): void {
  for (const key of [...infos.keys()]) {
    if (key.split('\n')[1] !== botId) continue
    infos.delete(key)
    fresh.delete(key)
  }
}

/** What a file is, read once it is near the screen (`near`); what was last known until then, or undefined. */
export function useBotFileInfo(bots: ComputerBots | undefined, botId: string | undefined, path: string | undefined, near: boolean): BotFileInfo | undefined {
  const key = bots && botId && path ? infoKey(bots, botId, path) : undefined
  const [info, setInfo] = useState(() => (key ? known.get(key) : undefined))
  useEffect(() => {
    if (!key) return undefined
    const now = known.get(key)
    if (now) setInfo(now)
    if (fresh.has(key) || !near) return undefined
    let live = true
    botFileInfo(bots!, botId!, path!)?.then((read) => { if (live) setInfo(read) }, () => undefined)
    return () => { live = false }
  }, [key, near])
  return info
}

/** Forgets what files were; tests start clean. */
export function resetBotFileInfo(): void {
  infos.clear()
  known.clear()
  fresh.clear()
}
