// Last-known bot chats, so a bot chat opens at once after the app restarts and then catches up with
// the computer. Kept like saved threads (threadCache.ts): per account, computer and bot, in the
// webview's IndexedDB, bounded by count and size. Only a chat the computer answered is saved, and only
// its newest messages; sending, answering and every other change still go to the computer, which
// decides whether this phone may.
import type { BotChatMessage } from './bots'
import { indexedDbThreadCacheBackend, ThreadCache, type CacheEntryKind, type ThreadCacheBackend, type ThreadCacheScope } from './threadCache'

/** Bump when the saved shape changes: entries of another format are dropped, never read. */
export const BOT_CHAT_CACHE_FORMAT = 1
export const BOT_CHAT_CACHE_MAX_CHATS = 32
export const BOT_CHAT_CACHE_MAX_BYTES = 4 * 1024 * 1024
/** A chat larger than this stays in memory only. */
export const BOT_CHAT_CACHE_MAX_CHAT_BYTES = 512 * 1024
/** The newest messages of a chat that are saved; older ones load from the computer, as before. */
export const BOT_CHAT_CACHE_MESSAGES = 100
export const BOT_CHAT_CACHE_DB = 'mousse-bot-chat-cache'

/** One bot chat as the phone last saw it. */
export interface CachedBotChat {
  messages: BotChatMessage[]
  /** Older messages than these are on the computer. */
  hasMore: boolean
  /** The bot's `last.at` in the lists when this was saved: a chat with the same one has nothing new. */
  lastAt?: string
  savedAt: number
}

export type BotChatCacheScope = ThreadCacheScope<CachedBotChat>

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const BOT_CHAT_KIND: CacheEntryKind<CachedBotChat> = {
  format: BOT_CHAT_CACHE_FORMAT,
  parse(value) {
    if (!Array.isArray(value.messages) || typeof value.hasMore !== 'boolean' || typeof value.savedAt !== 'number') return undefined
    if (value.lastAt !== undefined && typeof value.lastAt !== 'string') return undefined
    const messages = value.messages
    // Every field the transcript reads without a guard; anything else drops the whole saved chat.
    if (!messages.every((message) => isObject(message) && typeof message.id === 'string' && Number.isSafeInteger(message.seq) && typeof message.at === 'string'
      && (message.author === 'owner' || message.author === 'bot') && typeof message.kind === 'string' && typeof message.text === 'string' && Array.isArray(message.chips)))
      return undefined
    return {
      messages: messages as unknown as BotChatMessage[],
      hasMore: value.hasMore,
      ...(typeof value.lastAt === 'string' ? { lastAt: value.lastAt } : {}),
      savedAt: value.savedAt,
    }
  },
}

export function botChatCache(backend: ThreadCacheBackend | undefined = indexedDbThreadCacheBackend(undefined, BOT_CHAT_CACHE_DB)): ThreadCache<CachedBotChat> {
  return new ThreadCache<CachedBotChat>(backend, {
    kind: BOT_CHAT_KIND,
    maxThreads: BOT_CHAT_CACHE_MAX_CHATS,
    maxBytes: BOT_CHAT_CACHE_MAX_BYTES,
    maxThreadBytes: BOT_CHAT_CACHE_MAX_CHAT_BYTES,
  })
}

/** Messages by seq, each once: a newer copy of a message replaces the older. */
export function upsertMessages(held: readonly BotChatMessage[], incoming: readonly BotChatMessage[]): BotChatMessage[] {
  if (!incoming.length) return held as BotChatMessage[]
  const byId = new Map(held.map((message) => [message.id, message]))
  for (const message of incoming) byId.set(message.id, message)
  return [...byId.values()].sort((a, b) => a.seq - b.seq)
}

/**
 * `held` with a page of the same chat: what it held before the page, then the page. Undefined when the page has none of
 * `held`: messages are missing between the two, or what was held was deleted (a clear). Told by the ids alone: a number
 * may be given again.
 */
export function joinPage(held: readonly BotChatMessage[], page: readonly BotChatMessage[]): BotChatMessage[] | undefined {
  const ids = new Set(page.map((message) => message.id))
  const at = held.findIndex(({ id }) => ids.has(id))
  if (at < 0) return undefined
  return [...held.slice(0, at).filter((message) => message.seq < page[0]!.seq), ...page]
}

/**
 * The chat with the newest page added. When the page does not reach back to the held messages (a gap),
 * it replaces them, and older ones load from the computer again.
 */
export function withLatestPage(held: { messages: readonly BotChatMessage[]; hasMore: boolean } | undefined, page: readonly BotChatMessage[]): { messages: BotChatMessage[]; hasMore: boolean } {
  // The computer holds no messages any more (the chat was cleared there): neither does the phone.
  if (!page.length) return { messages: [], hasMore: false }
  const joined = held && joinPage(held.messages, page)
  return joined ? { messages: joined, hasMore: held.hasMore } : { messages: [...page], hasMore: true }
}

/** What is saved of a chat shown on the phone: its newest messages, with a note that older ones exist. */
export function savedChat(chat: { messages: readonly BotChatMessage[]; hasMore: boolean }, lastAt: string | undefined, now = Date.now()): CachedBotChat {
  const cut = chat.messages.length > BOT_CHAT_CACHE_MESSAGES
  return {
    // Like a saved draft, the offline copy needs the location alone.
    messages: (cut ? chat.messages.slice(-BOT_CHAT_CACHE_MESSAGES) : chat.messages).map((message) =>
      message.quotes ? { ...message, quotes: message.quotes.map(({ before, after, ...place }) => place) } : message),
    hasMore: cut || chat.hasMore,
    ...(lastAt ? { lastAt } : {}),
    savedAt: now,
  }
}
