// The owner's reaction on a bot's message (desktop `bots.chat.react`, mobile core/src/bot_reactions.rs): one emoji per
// message, or none. A pick shows at once as a pending reaction held here until the computer answers. When its answer is
// lost the pick is never sent again: it stays shown until a chat page read after that shows the message, which says
// how it ended. A confirmed pick also stays until a page read after the confirmation, so an older page can't undo it.
// Entries no page settles (a deleted message, a computer gone) expire. Pending picks are kept, capped, on this phone so
// a chat opened again still shows them.
import type { BotChatMessage } from '../../connection/bots'

/** Desktop's six quick reactions (`QUICK_REACTIONS`). */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const

/** Desktop's emoji for a bot chat (`BOT_EMOJI`), shown after "More reactions". */
export const BOT_EMOJI = [
  '😀', '😂', '🙂', '😉', '😍', '🥰', '😎', '🤔', '😅', '😬', '🙃', '😴', '😮', '😢', '😡', '🤯',
  '👍', '👎', '👌', '🙏', '👏', '🙌', '💪', '👋', '❤️', '🔥', '✅', '❌', '⭐', '🎉', '💡', '⚠️',
  '☕', '🍕', '🌧️', '☀️', '📌', '📎', '🗓️', '⏰',
] as const

/** At most this many reactions wait per bot chat, and in all, in at most this many UTF-8 bytes on this phone. */
export const MAX_PENDING_PER_BOT = 32
const MAX_PENDING = 64
export const MAX_SAVED_BYTES = 8 * 1024
export const STORAGE_KEY = 'mousse.botReactions.v1'
/** How long a lost or confirmed pick waits for a page to settle it before it is dropped. */
export const PENDING_LIFETIME_MS = 10 * 60_000

/** What picking `emoji` sets on a message reacted with `current`: it, or nothing when it is already there. */
export const toggled = (current: string | undefined, emoji: string): string | null => (current === emoji ? null : emoji)

/**
 * `sending`: on its way now. `lost`: it may have reached the computer; the chat says how it ended. `confirmed`: the
 * computer set it; shown until a page read after that shows it too.
 */
export type PendingPhase = 'sending' | 'lost' | 'confirmed'

export interface PendingReaction {
  botId: string
  messageId: string
  emoji: string | null
  phase: PendingPhase
  /** The stamp taken when it was lost or confirmed: a page whose read began after it settles it. 0 for one kept from an earlier session. */
  since?: number
  /** When it is dropped if no page settles it first. */
  expiresAt?: number
}

/** What a live region says. The same words twice in a row differ by an invisible mark, so a screen reader says them again. */
export interface Announcement { text: string; count: number }
export const nextAnnouncement = (was: Announcement, text: string): Announcement => ({ text, count: was.text === text ? was.count + 1 : was.count })
export const announcementText = ({ text, count }: Announcement): string => `${text}${count % 2 ? '​' : ''}`

const keyOf =(botId: string, messageId: string) => `${botId}\u0000${messageId}`
export const utf8Bytes = (text: string) => new TextEncoder().encode(text).length

function isPending(value: unknown): value is PendingReaction {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.botId === 'string' && !!entry.botId && entry.botId.length <= 200 &&
    typeof entry.messageId === 'string' && !!entry.messageId && entry.messageId.length <= 200 &&
    (entry.emoji === null || (typeof entry.emoji === 'string' && !!entry.emoji && entry.emoji.length <= 64))
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

export class ReactionJournal {
  private entries = new Map<string, PendingReaction>()
  private listeners = new Set<() => void>()
  private version = 0
  private clock = 0

  /** An order mark: take one before a chat read starts, and pass it as that page's `readAt`. */
  stamp = (): number => ++this.clock

  constructor(private readonly storage: Storage | undefined = safeStorage(), now = Date.now()) {
    try {
      const saved: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '[]')
      if (Array.isArray(saved)) {
        // Whatever was on its way when the app closed may have left: it waits for the chat, never sent again. The newest
        // are kept, within the same limits as new picks.
        const perBot = new Map<string, number>()
        const kept: PendingReaction[] = []
        for (const entry of saved.filter(isPending).reverse()) {
          const count = perBot.get(entry.botId) ?? 0
          if (count >= MAX_PENDING_PER_BOT || kept.length >= MAX_PENDING) continue
          perBot.set(entry.botId, count + 1)
          kept.unshift({ botId: entry.botId, messageId: entry.messageId, emoji: entry.emoji, phase: 'lost', since: 0, expiresAt: now + PENDING_LIFETIME_MS })
        }
        for (const entry of kept) this.entries.set(keyOf(entry.botId, entry.messageId), entry)
      }
    } catch {
      // A broken or unreadable copy holds nothing.
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  snapshot = (): number => this.version

  get(botId: string, messageId: string): PendingReaction | undefined {
    return this.entries.get(keyOf(botId, messageId))
  }

  /** The reaction a message shows: the pick held here over the chat's. */
  shown(botId: string, message: Pick<BotChatMessage, 'id' | 'reaction'>): string | undefined {
    const entry = this.get(botId, message.id)
    return entry ? entry.emoji ?? undefined : message.reaction
  }

  /** Drops lost and confirmed picks no page settled in time. */
  prune(now = Date.now()): void {
    let any = false
    for (const [key, entry] of this.entries) {
      if (entry.phase !== 'sending' && entry.expiresAt !== undefined && entry.expiresAt <= now) {
        this.entries.delete(key)
        any = true
      }
    }
    if (any) this.changed()
  }

  /** Holds a pick on its way. False when one for this message is already on its way, or too many wait. */
  begin(botId: string, messageId: string, emoji: string | null, now = Date.now()): boolean {
    this.prune(now)
    const key = keyOf(botId, messageId)
    const was = this.entries.get(key)
    if (was?.phase === 'sending') return false
    if (!was) {
      const waiting = [...this.entries.values()].filter((entry) => entry.phase !== 'confirmed')
      if (waiting.filter((entry) => entry.botId === botId).length >= MAX_PENDING_PER_BOT || waiting.length >= MAX_PENDING) return false
    }
    this.entries.delete(key)
    this.entries.set(key, { botId, messageId, emoji, phase: 'sending' })
    this.changed()
    return true
  }

  /** The computer refused the pick: the chat's row says the rest. */
  settle(botId: string, messageId: string): void {
    if (this.entries.delete(keyOf(botId, messageId))) this.changed()
  }

  /** The computer set `emoji`: it shows until a page read after now shows it too. */
  confirm(botId: string, messageId: string, emoji: string | null, now = Date.now()): void {
    this.mark(botId, messageId, { emoji, phase: 'confirmed' }, now)
  }

  /** Its answer was lost: it stays shown, and is never sent again. */
  lose(botId: string, messageId: string, now = Date.now()): void {
    this.mark(botId, messageId, { phase: 'lost' }, now)
  }

  private mark(botId: string, messageId: string, change: Partial<PendingReaction>, now: number): void {
    const key = keyOf(botId, messageId)
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.set(key, { ...entry, ...change, since: this.stamp(), expiresAt: now + PENDING_LIFETIME_MS })
    this.changed()
  }

  /**
   * A page whose read began at `readAt`, with the reaction confirmed after that kept: a page older than the computer's
   * answer can't undo it.
   */
  guard(botId: string, messages: readonly BotChatMessage[], readAt: number): BotChatMessage[] {
    return messages.map((message) => {
      const entry = this.get(botId, message.id)
      if (entry?.phase !== 'confirmed' || (entry.since ?? 0) < readAt) return message
      const { reaction: _stale, ...rest } = message
      return entry.emoji ? { ...rest, reaction: entry.emoji } : rest
    })
  }

  /** A chat page (the latest or an older one) whose read began at `readAt` settles the lost and confirmed picks on it. */
  settleFromChat(botId: string, messages: readonly Pick<BotChatMessage, 'id'>[], readAt: number): void {
    const ids = new Set(messages.map((message) => message.id))
    let any = false
    for (const [key, entry] of this.entries) {
      if (entry.botId === botId && entry.phase !== 'sending' && (entry.since ?? 0) < readAt && ids.has(entry.messageId)) {
        this.entries.delete(key)
        any = true
      }
    }
    if (any) this.changed()
  }

  private changed(): void {
    this.version += 1
    this.save()
    for (const listener of this.listeners) listener()
  }

  private save(): void {
    if (!this.storage) return
    // A confirmed pick is the computer's already: only the ones still waiting are kept.
    let list = [...this.entries.values()].filter((entry) => entry.phase !== 'confirmed').map(({ botId, messageId, emoji }) => ({ botId, messageId, emoji }))
    let text = JSON.stringify(list)
    while (utf8Bytes(text) > MAX_SAVED_BYTES && list.length) {
      list = list.slice(1)
      text = JSON.stringify(list)
    }
    try {
      if (list.length) this.storage.setItem(STORAGE_KEY, text)
      else this.storage.removeItem(STORAGE_KEY)
    } catch {
      // Storage full or blocked: the picks stay for this session.
    }
  }
}

/** The phone's one journal, shared by every bot chat. */
export const reactionJournal = new ReactionJournal()
