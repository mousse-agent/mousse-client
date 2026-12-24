// A bot's automations and reminders as this phone last read them (`bots.get`), for the reminder rows in its chat. A
// change made on a row or on the bot's page answers with the detail as it is then, so both show it. Kept per session
// (`ComputerBots`) and bot, as the desktop's botsStore `details`.
import { useCallback, useSyncExternalStore } from 'react'
import type { BotDetail, ComputerBots } from '../../connection/bots'

export interface BotDetailRead {
  detail?: BotDetail
  /** The rows (`rowKeyOf`) that were in the chat when the detail was asked for. One missing here is newer than it. */
  covers: ReadonlySet<string>
  /** Counts the changes shown, so a read that started before one is asked again and never undoes it. */
  changes: number
}

const EMPTY: BotDetailRead = { covers: new Set(), changes: 0 }
const reads = new WeakMap<ComputerBots, Map<string, BotDetailRead>>()
const listeners = new Set<() => void>()

const readOf = (bots: ComputerBots, botId: string) => reads.get(bots)?.get(botId) ?? EMPTY

function put(bots: ComputerBots, botId: string, read: BotDetailRead): void {
  let map = reads.get(bots)
  if (!map) reads.set(bots, (map = new Map()))
  map.set(botId, read)
  for (const listener of [...listeners]) listener()
}

/** What a change on the computer answered: the bot's detail as it is now. */
export function putBotDetail(bots: ComputerBots, botId: string, detail: BotDetail): void {
  const read = readOf(bots, botId)
  put(bots, botId, { ...read, detail, changes: read.changes + 1 })
}

/** Reads the detail again, for the rows `keys`. A failed read leaves what was shown. */
export async function loadBotDetail(bots: ComputerBots, botId: string, keys: Iterable<string> = readOf(bots, botId).covers): Promise<void> {
  const covers = new Set(keys)
  const before = readOf(bots, botId).changes
  const detail = await bots.get(botId).catch(() => undefined)
  if (!detail) return
  if (readOf(bots, botId).changes !== before) return loadBotDetail(bots, botId, covers)
  put(bots, botId, { detail, covers, changes: before })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useBotDetail(bots: ComputerBots, botId: string): BotDetailRead {
  const get = useCallback(() => readOf(bots, botId), [bots, botId])
  return useSyncExternalStore(subscribe, get, get)
}
