// A bot's automations and reminders as this phone last read them (`bots.get`), for the reminder rows opened in its chat:
// nothing is read while none is open. A change made on a row or on the bot's page answers with the detail as it is then,
// so both show it. Kept per session (`ComputerBots`) and bot, as the desktop's botsStore `details`.
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { BotDetail, ComputerBots } from '../../connection/bots'

export interface BotDetailRead {
  detail?: BotDetail
  /** The rows (`rowKeyOf`) that were open when the detail was asked for. One missing here may be newer than it. */
  covers: ReadonlySet<string>
  /** Counts the changes shown, so a read that started before one is asked again and never undoes it. */
  changes: number
  /** When it was asked for (`asks`): an answer to an earlier read never takes its place. */
  asked: number
}

const EMPTY: BotDetailRead = { covers: new Set(), changes: 0, asked: 0 }
const reads = new WeakMap<ComputerBots, Map<string, BotDetailRead>>()
const listeners = new Set<() => void>()
let asks = 0
/** The rows open now, by bot: one list for each reply whose reminders are open. */
const openRows = new WeakMap<ComputerBots, Map<string, Set<readonly string[]>>>()

const listsOf = (bots: ComputerBots, botId: string) => openRows.get(bots)?.get(botId) ?? new Set<readonly string[]>()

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

/** Reads the detail again for the rows that are open, if any is. A failed read leaves what was shown. */
export async function loadBotDetail(bots: ComputerBots, botId: string): Promise<void> {
  const covers = new Set([...listsOf(bots, botId)].flat())
  if (!covers.size) return
  const before = readOf(bots, botId).changes
  const asked = ++asks
  const detail = await bots.get(botId).catch(() => undefined)
  if (!detail) return
  if (readOf(bots, botId).changes !== before) return loadBotDetail(bots, botId)
  if (readOf(bots, botId).asked < asked) put(bots, botId, { detail, covers, changes: before, asked })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The bot's detail, for the rows `keys` (one array as long as they stay the same): read as they open, and with each later read until they close. */
export function useBotDetail(bots: ComputerBots, botId: string, keys: readonly string[]): BotDetailRead {
  useEffect(() => {
    let map = openRows.get(bots)
    if (!map) openRows.set(bots, (map = new Map()))
    const lists = map.get(botId) ?? new Set()
    map.set(botId, lists.add(keys))
    void loadBotDetail(bots, botId)
    return () => { lists.delete(keys) }
  }, [bots, botId, keys])
  const get = useCallback(() => readOf(bots, botId), [bots, botId])
  return useSyncExternalStore(subscribe, get, get)
}
