// Last-known Groups, so the Groups screen and a channel open at once after the app restarts and then
// catch up with the computer. Kept like saved threads and bot chats (threadCache.ts): per account and
// computer, in the webview's IndexedDB, bounded by count and size, with the same race guards (`mark`,
// `begin`, `refused`, `outdated`) and the same clears on sign-out and lost access. Only what the
// computer answered is saved; every change still goes to the computer, which decides whether this
// phone may. Each save replaces the entry, so a group, channel or message gone there is gone here too.
import { Capacitor } from '@capacitor/core'
import { isChannelMessage, type ChannelInfo, type ChannelMessage, type GroupInfo, type GroupSummary } from '../ui/groups/contract'
import { MAIN_LIST, packCopy, trimmed, unpackCopy, type GroupCopy, type PackedCopy } from '../ui/groups/groupCopy'
import { groupsCacheKeyStorage } from '../storage'
import { indexedDbThreadCacheBackend, ThreadCache, type CacheEntryKind, type ThreadCacheBackend, type ThreadCacheScope } from './threadCache'

/** Bump when the saved shape changes: entries of another format are dropped, never read. */
export const GROUPS_CACHE_FORMAT = 1
/** The groups list plus this many channel chats per account and computer, least recently used dropped first. */
export const GROUPS_CACHE_MAX_ENTRIES = 48
export const GROUPS_CACHE_MAX_BYTES = 4 * 1024 * 1024
/** An entry larger than this stays in memory only. */
export const GROUPS_CACHE_MAX_ENTRY_BYTES = 512 * 1024
/**
 * What is saved of a channel: its newest messages, and the replies read last; older ones load from the computer. The saved
 * copy is only a cache for a quick open: a chat shows any number of messages, read page by page as the person scrolls up,
 * and however far they scrolled back, only these are saved, so how much of a channel was read never makes its entry larger.
 */
export const GROUPS_CACHE_CHAT = { messages: 100, replies: 8, bytes: 400 * 1024 }
export const GROUPS_CACHE_DB = 'mousse-groups-cache'

/** The entry that holds the groups list. */
export const GROUPS_LIST_KEY = 'list'
/** The entry that holds one channel's newest messages. */
export const chatKey = (groupId: string, channelId: string) => JSON.stringify(['chat', groupId, channelId])
/** The entry that holds one channel's Group and channel details, so its chat opens while they load. */
export const detailsKey = (groupId: string, channelId: string) => JSON.stringify(['details', groupId, channelId])

/** The groups list, one channel's newest messages, or its details, as the phone last saw them. */
export type CachedGroups =
  | { kind: 'list'; groups: GroupSummary[]; savedAt: number }
  | { kind: 'chat'; copy: PackedCopy; savedAt: number }
  | { kind: 'details'; group: GroupInfo; channel?: ChannelInfo; savedAt: number }

/** Somebody's picture (a WebP in base64), under what it is: another one has another key. */
type SavedPicture = { data: string; savedAt: number }
export const pictureKey = (groupId: string, picture: string) => JSON.stringify(['picture', groupId, picture])
export const PICTURES_CACHE_DB = 'mousse-groups-pictures'
const PICTURES_KIND: CacheEntryKind<SavedPicture> = {
  format: 1,
  parse: ({ data, savedAt }) => (typeof data === 'string' && typeof savedAt === 'number' ? { data, savedAt } : undefined),
}

/** `pictures`: the people of these Groups. Counted apart, so that many faces push no channel out, and forgotten with them. */
export type GroupsCacheScope = ThreadCacheScope<CachedGroups> & { pictures?: ThreadCacheScope<SavedPicture> }

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Every field the Groups screen reads without a guard; anything else drops the whole entry.
const isGroup = (value: unknown): value is GroupSummary =>
  isObject(value) && typeof value.groupId === 'string' && typeof value.name === 'string' && typeof value.revision === 'string'
  && Array.isArray(value.channels) && value.channels.every(channel => isObject(channel)
    && typeof channel.channelId === 'string' && typeof channel.name === 'string' && typeof channel.unread === 'number')

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')

// Every field the channel chat reads without a guard.
const isGroupInfo = (value: unknown): value is GroupInfo => {
  if (!isGroup(value)) return false
  const group: Record<string, unknown> = value
  return typeof group.myMemberId === 'string' && typeof group.role === 'string'
    && Array.isArray(group.members) && group.members.every(member => isObject(member) && typeof member.memberId === 'string' && typeof member.name === 'string')
    && Array.isArray(group.bots) && group.bots.every(bot => isObject(bot) && typeof bot.botId === 'string' && typeof bot.name === 'string')
}

const isChannelInfo = (value: unknown): value is ChannelInfo =>
  isObject(value) && typeof value.groupId === 'string' && typeof value.channelId === 'string' && typeof value.name === 'string'
  && isStrings(value.memberIds) && isStrings(value.botIds) && typeof value.adminsOnly === 'boolean'

const isNumber = (value: unknown) => typeof value === 'string' && /^\d+$/.test(value)
const isCopy = (value: unknown): value is PackedCopy =>
  isObject(value) && [value.clock, value.head, value.floor ?? '0'].every(isNumber) && Array.isArray(value.messages) && value.messages.every(isChannelMessage)
  && isObject(value.lists) && Object.values(value.lists).every(list => isObject(list) && [list.from, list.to, list.maxRead ?? '0'].every(isNumber))
/**
 * A channel saved before its messages had a clock. It shows while the Group's server waits for its own update, and the
 * first page read there takes its place.
 */
function fromBefore(saved: unknown): PackedCopy | undefined {
  const messages = Array.isArray(saved) ? saved.map(message => ({ version: '0', ...message, clock: '0' }) as ChannelMessage) : [], last = messages.at(-1)
  return last && messages.every(isChannelMessage)
    ? { clock: '0', head: last.sequence, messages, lists: { [MAIN_LIST]: { from: messages[0]!.sequence, to: last.sequence, older: true } } } : undefined
}

const GROUPS_KIND: CacheEntryKind<CachedGroups> = {
  format: GROUPS_CACHE_FORMAT,
  parse(value) {
    if (typeof value.savedAt !== 'number') return undefined
    if (value.kind === 'list' && Array.isArray(value.groups) && value.groups.every(isGroup))
      return { kind: 'list', groups: value.groups, savedAt: value.savedAt }
    if (value.kind === 'chat') {
      const copy = isCopy(value.copy) ? value.copy : fromBefore(value.messages)
      return copy && { kind: 'chat', copy, savedAt: value.savedAt }
    }
    if (value.kind === 'details' && isGroupInfo(value.group) && (value.channel === undefined || isChannelInfo(value.channel)))
      return value.channel === undefined
        ? { kind: 'details', group: value.group, savedAt: value.savedAt }
        : { kind: 'details', group: value.group, channel: value.channel, savedAt: value.savedAt }
    return undefined
  },
}

export function groupsCache(backend: ThreadCacheBackend | undefined = indexedDbThreadCacheBackend(undefined, GROUPS_CACHE_DB)): ThreadCache<CachedGroups> {
  return new ThreadCache<CachedGroups>(backend, {
    kind: GROUPS_KIND,
    maxThreads: GROUPS_CACHE_MAX_ENTRIES,
    maxBytes: GROUPS_CACHE_MAX_BYTES,
    maxThreadBytes: GROUPS_CACHE_MAX_ENTRY_BYTES,
  })
}

/** The entry to save for a channel: the newest part of what the phone holds of it, and how far the live updates brought it. */
export const savedChat = (copy: GroupCopy, savedAt: number): CachedGroups => ({ kind: 'chat', copy: packCopy(trimmed(copy, GROUPS_CACHE_CHAT)), savedAt })

/**
 * The entry to save for the groups list. A Group this phone could not read, or only knows from another device
 * (whose name is not known yet), is not saved: the live list brings it.
 */
export function savedList(groups: readonly GroupSummary[], savedAt: number): CachedGroups {
  return { kind: 'list', groups: groups.filter(group => !group.unreachable && !group.discovered), savedAt }
}

/** The saved groups, or undefined when the entry is not a list. */
export const cachedGroups = (entry: CachedGroups | undefined) => (entry?.kind === 'list' ? entry.groups : undefined)
/** What was saved of a channel, or undefined when the entry is not a chat. */
export const cachedCopy = (entry: CachedGroups | undefined) => (entry?.kind === 'chat' ? unpackCopy(entry.copy) : undefined)

/** The saved details, or undefined when the entry holds none. */
export const cachedDetails = (entry: CachedGroups | undefined) =>
  (entry?.kind === 'details' ? { group: entry.group, channel: entry.channel } : undefined)

/** Whether a saved key belongs to this Group: the messages and details of its channels, and its people's pictures. */
export const isOfGroup = (groupId: string, key: string, kinds = ['chat', 'details', 'picture']) =>
  kinds.some(kind => key.startsWith(JSON.stringify([kind, groupId]).slice(0, -1) + ','))

// In slices: one call with every byte of a large entry as an argument goes past the engine's limit.
function toBase64(bytes: Uint8Array) {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}
const fromBase64 = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0))

/** Bytes encrypted with AES-GCM: a fresh IV each time, which stands before them. */
export async function sealed(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const secret = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes))
  const out = new Uint8Array(iv.length + secret.length)
  out.set(iv)
  out.set(secret, iv.length)
  return out
}
export async function unsealed(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12)))
}

/**
 * Keeps what is saved encrypted (`sealed`) with a key from `key()`. The index rows (account,
 * Group and channel IDs, sizes, times) stay readable so bounds and clears work without the key. A save without the
 * key fails, and the cache keeps it in memory only; a read that cannot be decrypted is a missing entry.
 */
export function encryptedBackend(inner: ThreadCacheBackend, key: () => Promise<CryptoKey>): ThreadCacheBackend {
  return {
    rows: () => inner.rows(),
    touch: row => inner.touch(row),
    delete: keys => inner.delete(keys),
    async put(row, data) {
      await inner.put(row, toBase64(await sealed(await key(), new TextEncoder().encode(data))))
    },
    async get(rowKey) {
      const saved = await inner.get(rowKey)
      if (saved === undefined) return undefined
      try {
        return new TextDecoder().decode(await unsealed(await key(), fromBase64(saved)))
      } catch {
        return undefined
      }
    },
  }
}

/** The key kept in secure storage, made once. A failure is tried again on the next use. */
export function secureCacheKey(storage: { get(): Promise<string | null>; set(value: string): Promise<void> } = groupsCacheKeyStorage): () => Promise<CryptoKey> {
  let loading: Promise<CryptoKey> | undefined
  return () => {
    loading ??= (async () => {
      let raw = await storage.get()
      if (!raw) {
        raw = toBase64(crypto.getRandomValues(new Uint8Array(32)))
        await storage.set(raw)
      }
      return crypto.subtle.importKey('raw', fromBase64(raw), 'AES-GCM', false, ['encrypt', 'decrypt'])
    })()
    loading.catch(() => { loading = undefined })
    return loading
  }
}

/** The one key of all that this phone keeps of Groups. */
export const groupsKey = secureCacheKey()

/** Encrypted on disk in the app, in memory only where secure storage is not native. */
function onPhone(name: string) {
  const disk = Capacitor.isNativePlatform() && globalThis.crypto?.subtle ? indexedDbThreadCacheBackend(undefined, name) : undefined
  return disk && encryptedBackend(disk, groupsKey)
}

let shared: ThreadCache<CachedGroups> | undefined
/** The phone's saved Groups. */
function sharedGroupsCache(): ThreadCache<CachedGroups> {
  return shared ??= new ThreadCache<CachedGroups>(onPhone(GROUPS_CACHE_DB), {
    kind: GROUPS_KIND,
    maxThreads: GROUPS_CACHE_MAX_ENTRIES,
    maxBytes: GROUPS_CACHE_MAX_BYTES,
    maxThreadBytes: GROUPS_CACHE_MAX_ENTRY_BYTES,
  })
}

let sharedFaces: ThreadCache<SavedPicture> | undefined
/** The pictures of people in them. `groupPictures.ts` has those that show in memory. */
function sharedPictures(): ThreadCache<SavedPicture> {
  return sharedFaces ??= new ThreadCache<SavedPicture>(onPhone(PICTURES_CACHE_DB), { kind: PICTURES_KIND, maxThreads: 1_000, maxBytes: 30 * 1024 * 1024, memoryThreads: 1 })
}

/**
 * The saved Groups of one sign-in (`account` names the Groups source, `profileId` the person). Opening it forgets
 * what any other sign-in of that source saved, so a phone that signs in as someone else never shows the last one's.
 */
export function openGroupsScope(account: string, profileId: string, cache = sharedGroupsCache(), faces = sharedPictures()): GroupsCacheScope {
  for (const one of [cache, faces]) void one.retainComputers(account, new Set([profileId])).catch(() => undefined)
  const scope = cache.scope(account, profileId), pictures = faces.scope(account, profileId)
  // Whatever takes a Group away takes its people's pictures along.
  return {
    ...scope, pictures,
    retain: async keep => { await Promise.all([scope.retain(keep), pictures.retain(keep)]) },
    refused: async (request, key) => { await Promise.all([scope.refused(request, key), key === undefined && pictures.clear()]) },
    clear: async () => { await Promise.all([scope.clear(), pictures.clear()]) },
  }
}

// What lost access takes away (a refused Group, a channel taken away) before any scope of its source opened, as during
// the first sign-in check, by source: the next scope of that source forgets it before anything shows, also on another
// screen or after the one that heard it closed.
const deferred = new Map<string, Array<(scope: GroupsCacheScope) => void>>()
export function forgetWhenOpen(account: string, forget: (scope: GroupsCacheScope) => void) {
  deferred.set(account, [...deferred.get(account) ?? [], forget])
}
export function takeDeferred(account: string): Array<(scope: GroupsCacheScope) => void> {
  const all = deferred.get(account) ?? []
  deferred.delete(account)
  return all
}

/** Forgets every saved Group of a source: on sign-out. */
export async function forgetGroups(account: string, cache = sharedGroupsCache(), faces = sharedPictures()): Promise<void> {
  // At once for every scope of the source, also one that has saved nothing yet but has a read under way.
  await Promise.all([cache, faces].map(one => one.clearAccount(account).catch(() => undefined)))
}

// The saved Groups behind a session's request function, so the channel chat reads and saves the messages of the
// sign-in that asks, and of no other (a source not saved on this phone has none).
const scopes = new WeakMap<object, GroupsCacheScope>()
export function bindGroupsScope(request: object, scope: GroupsCacheScope) { scopes.set(request, scope) }
export function groupsScopeOf(request: object) { return scopes.get(request) }

/** The saved entries to keep after a whole list: those of its channels, and all of a Group it could not reach for now. */
export function keptEntries(groups: readonly GroupSummary[], refusal: (code: string) => boolean): (key: string) => boolean {
  const keep = new Set<string>([GROUPS_LIST_KEY])
  const unknown = groups.filter(group => group.unreachable && !refusal(group.unreachable)).map(group => group.groupId)
  for (const group of groups) if (!group.unreachable) for (const channel of group.channels) {
    keep.add(chatKey(group.groupId, channel.channelId))
    keep.add(detailsKey(group.groupId, channel.channelId))
  }
  const listed = groups.filter(group => !group.unreachable).map(group => group.groupId)
  return key => keep.has(key) || unknown.some(groupId => isOfGroup(groupId, key)) || listed.some(groupId => isOfGroup(groupId, key, ['picture']))
}

// A channel this phone may no longer read: its saved messages and details go, and screens are told, whichever screen
// heard of it and whether or not that one is still open. With `under`, a copy saved from a later answer stays: a screen
// lets go of what it shows only when its own sign-in's saved copy is gone (`peek`).
type ChannelGone = (groupId: string, channelId: string) => void
const goneListeners = new Set<ChannelGone>()
export function forgetSavedChannel(scope: GroupsCacheScope | undefined, groupId: string, channelId: string, under?: number) {
  if (scope && under !== undefined) {
    void scope.refused(under, chatKey(groupId, channelId))
    void scope.refused(under, detailsKey(groupId, channelId))
  } else if (scope) {
    scope.remove(chatKey(groupId, channelId))
    scope.remove(detailsKey(groupId, channelId))
  }
  for (const listener of [...goneListeners]) listener(groupId, channelId)
}
export function onSavedChannelGone(listener: ChannelGone): () => void {
  goneListeners.add(listener)
  return () => { goneListeners.delete(listener) }
}

// A Group answered (a live read of one of its channels, or its live watch going on): it is reachable, whatever the last
// list said. A screen that shows it out of reach checks its channel again then, instead of waiting for a list read that
// may not come again (one is read when the watch goes on, and its answer may still be the old one).
type GroupAnswered = (groupId: string) => void
const answeredListeners = new Set<GroupAnswered>()
export function toldGroupAnswered(groupId: string) {
  for (const listener of [...answeredListeners]) listener(groupId)
}
export function onGroupAnswered(listener: GroupAnswered): () => void {
  answeredListeners.add(listener)
  return () => { answeredListeners.delete(listener) }
}
