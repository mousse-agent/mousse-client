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
  for (const match of text.matchAll(/!\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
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
 * first (`messageId`). The owner's files are their own sends, never linked.
 */
export function earlierFiles(messages: readonly Pick<BotChatMessage, 'id' | 'author' | 'attachments'>[]): Map<string, Map<string, string>> {
  const first = new Map<string, string>()
  const repeats = new Map<string, Map<string, string>>()
  for (const message of messages) {
    if (message.author !== 'bot') continue
    for (const file of message.attachments ?? []) {
      if (!file.path) continue
      const earlier = first.get(file.path)
      if (earlier === undefined) first.set(file.path, message.id)
      else if (earlier !== message.id) {
        let map = repeats.get(message.id)
        if (!map) repeats.set(message.id, (map = new Map()))
        map.set(file.path, earlier)
      }
    }
  }
  return repeats
}

/** The anchor a file's preview carries, so a later "Same file as above" can find it. */
export const fileAnchor = (messageId: string, path: string): string => `${messageId}\n${path}`

// ---- What a file is, from its first page ----

const infos = new Map<string, Promise<BotFileInfo>>()
const known = new Map<string, BotFileInfo>()
/** Computers that can't tell a file's size: their chips show the name alone. */
const noInfo = new WeakSet<ComputerBots>()
const computerKeys = new WeakMap<ComputerBots, number>()
let nextComputer = 0
const infoKey = (bots: ComputerBots, botId: string, path: string) => {
  let id = computerKeys.get(bots)
  if (id === undefined) computerKeys.set(bots, (id = nextComputer++))
  return `${id}\n${botId}\n${path}`
}

/** Reads what a file is once per app run (one page of it), shared by every preview of it. */
export function botFileInfo(bots: ComputerBots, botId: string, path: string): Promise<BotFileInfo> | undefined {
  if (!bots.fileInfo || noInfo.has(bots)) return undefined
  const key = infoKey(bots, botId, path)
  let read = infos.get(key)
  if (!read) {
    read = bots.fileInfo(botId, path)
    infos.set(key, read)
    read.then((info) => known.set(key, info), (error: unknown) => {
      infos.delete(key)
      if (isBotsUnsupported(error)) noInfo.add(bots)
    })
  }
  return read
}

/** What a file is, read once it is near the screen (`near`); undefined until then, or when it can't be told. */
export function useBotFileInfo(bots: ComputerBots | undefined, botId: string | undefined, path: string | undefined, near: boolean): BotFileInfo | undefined {
  const key = bots && botId && path ? infoKey(bots, botId, path) : undefined
  const [info, setInfo] = useState(() => (key ? known.get(key) : undefined))
  useEffect(() => {
    if (!key) return undefined
    const now = known.get(key)
    if (now) { setInfo(now); return undefined }
    if (!near) return undefined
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
}
