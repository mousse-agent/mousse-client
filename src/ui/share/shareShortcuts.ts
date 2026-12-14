/**
 * Direct share on Android: the threads and bot chats this phone sent to last show in other apps' share sheets, so a
 * share can go straight to one. Kept here, on this phone only: each destination's computer, thread or bot id and its
 * name, under an opaque id that is all Android and the share intent carry. No message text is kept.
 *
 * A share that comes through one of these shortcuts names its id; it is looked up here and opens that chat's composer
 * with the items in it, ready to send. An id this phone does not know, or a chat that is gone, opens the normal picker.
 */
import type { BotLook } from '../bots/look'
import { sourceTargets, type ShareSource, type ShareTargetRow } from './shareTargets'

export type ShareDestination =
  | { kind: 'thread'; nodeId: string; threadId: string }
  | { kind: 'bot'; nodeId: string; botId: string }

export interface RecentDestination {
  /** Opaque: what the shortcut and its share intent carry. */
  id: string
  destination: ShareDestination
  /** The thread's title or the bot's name as last seen; empty until the lists name it. */
  name: string
  /** When this phone last sent there. */
  at: number
}

/** How many shortcuts go to the share sheet: Android shows about four per app. */
export const SHORTCUTS_MAX = 4
/** How many destinations are kept, so one that is gone for now leaves others to show. */
const KEEP_MAX = 8
const STORAGE_KEY = 'mousse.shareShortcuts.v1'
/** The shape of an id: what the native side accepts too (MousseSharePlugin.isShortcutId). */
export const SHORTCUT_ID = /^s[0-9a-f]{16}$/

const ID_PART = /^[^\s\u0000-\u001f]{1,300}$/

function validDestination(raw: unknown): ShareDestination | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const entry = raw as Record<string, unknown>
  if (typeof entry.nodeId !== 'string' || !ID_PART.test(entry.nodeId)) return undefined
  if (entry.kind === 'thread' && typeof entry.threadId === 'string' && ID_PART.test(entry.threadId)) return { kind: 'thread', nodeId: entry.nodeId, threadId: entry.threadId }
  if (entry.kind === 'bot' && typeof entry.botId === 'string' && ID_PART.test(entry.botId)) return { kind: 'bot', nodeId: entry.nodeId, botId: entry.botId }
  return undefined
}

/** The kept list as stored, dropping anything malformed. */
export function parseRecent(raw: unknown): RecentDestination[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item): RecentDestination[] => {
    if (!item || typeof item !== 'object') return []
    const entry = item as Record<string, unknown>
    const destination = validDestination(entry.destination)
    if (!destination || typeof entry.id !== 'string' || !SHORTCUT_ID.test(entry.id)) return []
    return [{ id: entry.id, destination, name: typeof entry.name === 'string' ? entry.name.slice(0, 200) : '', at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0 }]
  }).slice(0, KEEP_MAX)
}

export function sameDestination(a: ShareDestination, b: ShareDestination): boolean {
  if (a.kind !== b.kind || a.nodeId !== b.nodeId) return false
  return a.kind === 'thread' ? b.kind === 'thread' && a.threadId === b.threadId : b.kind === 'bot' && a.botId === b.botId
}

function newId(): string {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  return `s${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

/** The list with this destination first, keeping its id (so its shortcut stays the same one). */
export function withSent(list: readonly RecentDestination[], destination: ShareDestination, name = '', now = Date.now(), makeId: () => string = newId): RecentDestination[] {
  const earlier = list.find((entry) => sameDestination(entry.destination, destination))
  const entry: RecentDestination = { id: earlier?.id ?? makeId(), destination, name: name || earlier?.name || '', at: now }
  return [entry, ...list.filter((other) => other !== earlier)].slice(0, KEEP_MAX)
}

export type DestinationState =
  | { state: 'found'; row: ShareTargetRow }
  /** Its computer's lists are not known yet. */
  | { state: 'waiting' }
  /** Removed, archived or hidden, or its computer is forgotten. */
  | { state: 'gone' }

/** Where a destination stands against the computers' lists. */
export function destinationState(destination: ShareDestination, sources: readonly ShareSource[]): DestinationState {
  const source = sources.find((candidate) => candidate.nodeId === destination.nodeId)
  if (!source) return { state: 'gone' }
  if (!source.lists) return { state: 'waiting' }
  const row = sourceTargets(source).find((candidate) => candidate.kind === destination.kind && (candidate.route.name === 'thread'
    ? destination.kind === 'thread' && candidate.route.threadId === destination.threadId
    : destination.kind === 'bot' && candidate.route.botId === destination.botId))
  return row ? { state: 'found', row } : { state: 'gone' }
}

export type ShortcutResolution = DestinationState | { state: 'unknown' }

/** What a shortcut id names on this phone: a chat to open, one still loading, one gone, or nothing it knows. */
export function resolveShortcut(id: string | undefined, list: readonly RecentDestination[], sources: readonly ShareSource[]): ShortcutResolution {
  if (!id || !SHORTCUT_ID.test(id)) return { state: 'unknown' }
  const entry = list.find((candidate) => candidate.id === id)
  return entry ? destinationState(entry.destination, sources) : { state: 'unknown' }
}

/**
 * The list once destinations that are gone are dropped (removed or archived chats, forgotten computers) and names are
 * brought up to date. `sources` holds the computers this phone still has; one not there is forgotten. The same array
 * comes back when nothing changed.
 */
export function pruneRecent(list: readonly RecentDestination[], sources: readonly ShareSource[]): readonly RecentDestination[] {
  let changed = false
  const kept = list.flatMap((entry) => {
    const found = destinationState(entry.destination, sources)
    if (found.state === 'gone') {
      changed = true
      return []
    }
    if (found.state === 'found' && found.row.title !== entry.name) {
      changed = true
      return [{ ...entry, name: found.row.title }]
    }
    return [entry]
  })
  return changed ? kept : list
}

export interface ShortcutPlan {
  id: string
  label: string
  kind: ShareDestination['kind']
  /** The bot's look, for its face as the icon. */
  look?: BotLook
}

/** The shortcuts to publish, newest first: named destinations that are not known to be gone. */
export function shortcutPlan(list: readonly RecentDestination[], sources: readonly ShareSource[]): ShortcutPlan[] {
  const plan: ShortcutPlan[] = []
  for (const entry of [...list].sort((a, b) => b.at - a.at)) {
    if (plan.length >= SHORTCUTS_MAX) break
    const found = destinationState(entry.destination, sources)
    if (found.state === 'gone') continue
    const label = (found.state === 'found' ? found.row.title : entry.name).trim()
    if (!label) continue
    const look = found.state === 'found' && found.row.kind === 'bot' ? found.row.bot.look : undefined
    plan.push({ id: entry.id, label, kind: entry.destination.kind, ...(look ? { look } : {}) })
  }
  return plan
}

// The kept list, read once and shared by the watcher (ShareShortcuts) and the picker.
let cached: readonly RecentDestination[] | undefined
const listeners = new Set<() => void>()

export function recentDestinations(): readonly RecentDestination[] {
  if (cached) return cached
  try {
    cached = parseRecent(JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '[]'))
  } catch {
    cached = []
  }
  return cached
}

export function saveRecentDestinations(list: readonly RecentDestination[]): void {
  cached = list
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    // Kept for this run only.
  }
  for (const listener of listeners) listener()
}

export function subscribeRecentDestinations(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** A message from this phone went to this thread or bot chat. */
export function noteSentTo(destination: ShareDestination, name = ''): void {
  saveRecentDestinations(withSent(recentDestinations(), destination, name))
}

/** Tests: forget what was read. */
export function resetRecentDestinations(): void {
  cached = undefined
}
