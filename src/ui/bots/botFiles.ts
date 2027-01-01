// What each file of a bot chat message shows as, and which of them show at all. A file is previewed by its kind (a
// picture, an animated GIF, a video), any other is a small card with how it starts; HTML and SVG are never drawn. A
// message lists each place in the bot's files folder once, a picture its words already show (`![..](path)`) is not shown
// again among its files, and a picture or video an earlier loaded message already shows is a "Same file as above" link.
import { useEffect, useState } from 'react'
import { isBotsUnsupported, type BotChatFile, type BotChatMessage, type BotFileInfo, type ComputerBots } from '../../connection/bots'
import { extensionOf } from '../lib/replyFiles'
import { botImageSource } from './BotImages'
import { lexMarkdown } from '../timeline/markdownLexer'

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
  if (!text.includes('![')) return found
  // The pictures the words draw, from the same Markdown the chat shows: one named in code (a span, a fence or an
  // indented block) draws nothing, so its file still shows among the files.
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return }
    if (!value || typeof value !== 'object') return
    const token = value as { type?: string; href?: string; tokens?: unknown; items?: unknown; header?: unknown; rows?: unknown }
    if (token.type === 'image' && token.href) {
      // Resolved as the chat resolves it to draw it (`botImageSource` decodes it once).
      const source = botImageSource(token.href, botId)
      if (source.kind === 'file') found.add(source.ref)
    }
    visit(token.tokens)
    visit(token.items)
    visit(token.header)
    visit(token.rows)
  }
  visit(lexMarkdown(text))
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
 * For each loaded message, the pictures and videos an earlier loaded message already shows, by place: the later one
 * links to the first (`messageId`) that shows it, in place of the same large picture again. Both read the file at that
 * place as it is now, so they show the same file. Any other file is a small card each time, and the owner's files are
 * their own sends, never linked.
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
      if (!path || links.has(path) || !/^(?:image|gif|video)$/.test(botFileKind(file))) continue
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
/** Computers that can't tell a file's size: their cards show the name alone. */
const noInfo = new WeakSet<ComputerBots>()
const computerKeys = new WeakMap<ComputerBots, number>()
let nextComputer = 0
const infoKey = (bots: ComputerBots, botId: string, path: string) => {
  let id = computerKeys.get(bots)
  if (id === undefined) computerKeys.set(bots, (id = nextComputer++))
  return `${id}\n${botId}\n${path}`
}
const MAX_KNOWN = 500
/** Told each time what a file is was read, by any preview or tap, so every preview of it shows the same. */
const infoListeners = new Set<(key: string) => void>()

/** Reads what a file is (one page of it) once per chat opening, shared by every preview of it. */
export function botFileInfo(bots: ComputerBots, botId: string, path: string): Promise<BotFileInfo> | undefined {
  if (!bots.fileInfo || noInfo.has(bots)) return undefined
  const key = infoKey(bots, botId, path)
  let read = infos.get(key)
  if (!read) {
    read = bots.fileInfo(botId, path)
    infos.set(key, read)
    const mine = read
    read.then((info) => {
      // A read the chat's opening replaced since: what it says is older than the read after it.
      if (infos.get(key) !== mine) return
      known.delete(key)
      known.set(key, info)
      fresh.add(key)
      for (const oldest of known.keys()) {
        if (known.size <= MAX_KNOWN) break
        known.delete(oldest)
        fresh.delete(oldest)
      }
      for (const listener of [...infoListeners]) listener(key)
    }, (error: unknown) => {
      if (infos.get(key) !== mine) return
      infos.delete(key)
      if (isBotsUnsupported(error)) noInfo.add(bots)
    })
  }
  return read
}

/** The read of what a file is that is current (`botFileInfo`), without starting one. */
export function currentBotFileInfo(bots: ComputerBots, botId: string, path: string): Promise<BotFileInfo> | undefined {
  return infos.get(infoKey(bots, botId, path))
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
  // Read by this preview or anything else (a tap that needed it, another preview of the file): shown here too.
  useEffect(() => {
    if (!key) return undefined
    const update = (changed: string) => { if (changed === key) setInfo(known.get(key)) }
    infoListeners.add(update)
    return () => { infoListeners.delete(update) }
  }, [key])
  useEffect(() => {
    if (!key) return undefined
    const now = known.get(key)
    if (now) setInfo(now)
    if (fresh.has(key) || !near) return undefined
    void botFileInfo(bots!, botId!, path!)?.catch(() => undefined)
    return undefined
  }, [key, near])
  return info
}

/** Forgets what files were; tests start clean. */
export function resetBotFileInfo(): void {
  infos.clear()
  known.clear()
  fresh.clear()
}
