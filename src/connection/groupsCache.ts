// Last-known Groups, so the Groups screen and a channel open at once after the app restarts and then
// catch up with the computer. Kept like saved threads and bot chats (threadCache.ts): per account and
// computer, in the webview's IndexedDB, bounded by count and size, with the same race guards (`mark`,
// `begin`, `refused`, `outdated`) and the same clears on sign-out and lost access. Only what the
// computer answered is saved; every change still goes to the computer, which decides whether this
// phone may. Each save replaces the entry, so a group, channel or message gone there is gone here too.
import { Capacitor } from '@capacitor/core'
import { isMessage, type ChannelInfo, type GroupInfo, type GroupSummary, type Message } from '../ui/groups/contract'
import { groupsCacheKeyStorage } from '../storage'
import { indexedDbThreadCacheBackend, ThreadCache, type CacheEntryKind, type ThreadCacheBackend, type ThreadCacheScope } from './threadCache'

/** Bump when the saved shape changes: entries of another format are dropped, never read. */
export const GROUPS_CACHE_FORMAT = 1
/** The groups list plus this many channel chats per account and computer, least recently used dropped first. */
export const GROUPS_CACHE_MAX_ENTRIES = 48
export const GROUPS_CACHE_MAX_BYTES = 4 * 1024 * 1024
/** An entry larger than this stays in memory only. */
export const GROUPS_CACHE_MAX_ENTRY_BYTES = 512 * 1024
/** The newest messages of a channel that are saved; older ones load from the computer, as before. */
export const GROUPS_CACHE_MESSAGES = 100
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
  | { kind: 'chat'; messages: Message[]; savedAt: number }
  | { kind: 'details'; group: GroupInfo; channel?: ChannelInfo; savedAt: number }

export type GroupsCacheScope = ThreadCacheScope<CachedGroups>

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

const GROUPS_KIND: CacheEntryKind<CachedGroups> = {
  format: GROUPS_CACHE_FORMAT,
  parse(value) {
    if (typeof value.savedAt !== 'number') return undefined
    if (value.kind === 'list' && Array.isArray(value.groups) && value.groups.every(isGroup))
      return { kind: 'list', groups: value.groups, savedAt: value.savedAt }
    if (value.kind === 'chat' && Array.isArray(value.messages) && value.messages.every(isMessage))
      return { kind: 'chat', messages: value.messages, savedAt: value.savedAt }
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

/** The entry to save for a channel's newest page: its newest messages, each once, oldest first. */
export function savedChat(messages: readonly Message[], savedAt: number): CachedGroups {
  const byId = new Map<string, Message>()
  for (const message of messages) byId.set(message.messageId, message)
  return { kind: 'chat', messages: [...byId.values()].slice(-GROUPS_CACHE_MESSAGES), savedAt }
}

/**
 * The entry to save for the groups list. A Group this phone could not read, or only knows from another device
 * (whose name is not known yet), is not saved: the live list brings it.
 */
export function savedList(groups: readonly GroupSummary[], savedAt: number): CachedGroups {
  return { kind: 'list', groups: groups.filter(group => !group.unreachable && !group.discovered), savedAt }
}

/** The saved groups, or undefined when the entry is not a list. */
export const cachedGroups = (entry: CachedGroups | undefined) => (entry?.kind === 'list' ? entry.groups : undefined)
/** The saved messages, or undefined when the entry is not a chat. */
export const cachedMessages = (entry: CachedGroups | undefined) => (entry?.kind === 'chat' ? entry.messages : undefined)

const sequenceOf = (value: unknown) => (typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : undefined)

/**
 * A channel's messages saved before this app start, on their way from the phone's storage. They are older than every page
 * the computer gives meanwhile, so each page says which of them still stand, whichever chat of the channel asked for it and
 * whether or not that chat is still open.
 */
export class StoredMessages {
  /** Settles once the storage was read; never rejects. */
  readonly ready: Promise<void>
  /** Retention removed every message up to this one. */
  floor = 0n
  private head?: bigint
  private readonly ids = new Map<string, string>()
  private saved?: Message[]
  private dropped = false

  constructor(read: Promise<Message[] | undefined>) {
    this.ready = read.then(saved => { this.saved = saved }, () => undefined)
  }

  /** Access was lost meanwhile: none of them comes back, also once the channel is allowed again. */
  drop() { this.dropped = true }

  /** The computer gave this page. A lower head than an earlier one means a server restored from a backup. */
  accept(page: { head?: unknown; floor?: unknown; messages: readonly unknown[] }) {
    const head = sequenceOf(page.head), floor = sequenceOf(page.floor)
    if (head !== undefined && (this.head === undefined || head < this.head)) this.head = head
    if (floor !== undefined && floor > this.floor) this.floor = floor
    // Above the lowest head nothing saved stands, so the IDs there are not needed.
    for (const message of page.messages) if (isMessage(message)) {
      const at = sequenceOf(message.sequence)
      if (at !== undefined && (this.head === undefined || at <= this.head)) this.ids.set(message.sequence, message.messageId)
    }
  }

  /** The saved messages that still stand by all pages so far; undefined when none do. Only once `ready`. */
  standing(): Message[] | undefined {
    if (this.dropped || !this.saved) return undefined
    if (this.head === undefined && !this.floor && !this.ids.size) return this.saved
    const kept = this.saved.filter(message => {
      const at = sequenceOf(message.sequence)
      return at !== undefined && at > this.floor && (this.head === undefined || at <= this.head)
    })
    // Another message where one was saved is another history from there on, or from before: what agrees below it stands.
    const given = new Set(this.ids.values())
    let agreed = 0
    for (const [i, { sequence, messageId }] of kept.entries()) {
      const id = this.ids.get(sequence)
      if (id === messageId) agreed = i + 1
      else if (id !== undefined || given.has(messageId)) return agreed ? kept.slice(0, agreed) : undefined
    }
    return kept.length ? kept : undefined
  }
}

// The reads on their way, for each sign-in: a chat closed and opened again meanwhile waits for the same one.
const storedReads = new WeakMap<GroupsCacheScope, Map<string, StoredMessages>>()
/**
 * The messages saved before this app start, when they are not in memory yet. Live ones saved while they are read do not
 * take their place, so the chat can join the two.
 */
export function storedMessages(scope: GroupsCacheScope, key: string): StoredMessages | undefined {
  const reads = storedReads.get(scope) ?? new Map<string, StoredMessages>()
  storedReads.set(scope, reads)
  if (reads.has(key) || scope.peek(key)) return reads.get(key)
  const read = new StoredMessages(scope.stored(key).then(cachedMessages))
  reads.set(key, read)
  void read.ready.then(() => reads.delete(key))
  return read
}

/** The saved details, or undefined when the entry holds none. */
export const cachedDetails = (entry: CachedGroups | undefined) =>
  (entry?.kind === 'details' ? { group: entry.group, channel: entry.channel } : undefined)

/** Whether a saved key belongs to this Group's channels: their messages or details. */
export const isOfGroup = (groupId: string, key: string) =>
  ['chat', 'details'].some(kind => key.startsWith(JSON.stringify([kind, groupId]).slice(0, -1) + ','))

// In slices: one call with every byte of a large entry as an argument goes past the engine's limit.
function toBase64(bytes: Uint8Array) {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}
const fromBase64 = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0))

/**
 * Keeps what is saved encrypted (AES-GCM, a fresh IV per save) with a key from `key()`. The index rows (account,
 * Group and channel IDs, sizes, times) stay readable so bounds and clears work without the key. A save without the
 * key fails, and the cache keeps it in memory only; a read that cannot be decrypted is a missing entry.
 */
export function encryptedBackend(inner: ThreadCacheBackend, key: () => Promise<CryptoKey>): ThreadCacheBackend {
  return {
    rows: () => inner.rows(),
    touch: row => inner.touch(row),
    delete: keys => inner.delete(keys),
    async put(row, data) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(data)))
      const out = new Uint8Array(iv.length + sealed.length)
      out.set(iv)
      out.set(sealed, iv.length)
      await inner.put(row, toBase64(out))
    },
    async get(rowKey) {
      const saved = await inner.get(rowKey)
      if (saved === undefined) return undefined
      try {
        const bytes = fromBase64(saved)
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await key(), bytes.slice(12))
        return new TextDecoder().decode(plain)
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

let shared: ThreadCache<CachedGroups> | undefined
/** The phone's saved Groups: encrypted on disk in the app, in memory only where secure storage is not native. */
function sharedGroupsCache(): ThreadCache<CachedGroups> {
  const disk = Capacitor.isNativePlatform() && globalThis.crypto?.subtle ? indexedDbThreadCacheBackend(undefined, GROUPS_CACHE_DB) : undefined
  return shared ??= new ThreadCache<CachedGroups>(disk && encryptedBackend(disk, secureCacheKey()), {
    kind: GROUPS_KIND,
    maxThreads: GROUPS_CACHE_MAX_ENTRIES,
    maxBytes: GROUPS_CACHE_MAX_BYTES,
    maxThreadBytes: GROUPS_CACHE_MAX_ENTRY_BYTES,
  })
}

/**
 * The saved Groups of one sign-in (`account` names the Groups source, `profileId` the person). Opening it forgets
 * what any other sign-in of that source saved, so a phone that signs in as someone else never shows the last one's.
 */
export function openGroupsScope(account: string, profileId: string, cache = sharedGroupsCache()): GroupsCacheScope {
  void cache.retainComputers(account, new Set([profileId])).catch(() => undefined)
  return cache.scope(account, profileId)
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
export function forgetGroups(account: string, cache = sharedGroupsCache()): Promise<void> {
  // At once for every scope of the source, also one that has saved nothing yet but has a read under way.
  return cache.clearAccount(account).catch(() => undefined)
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
  return key => keep.has(key) || unknown.some(groupId => isOfGroup(groupId, key))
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
