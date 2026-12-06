// Keeps one computer's saved bot chats (botChatCache.ts) in step with its live lists: chats of bots the
// lists no longer show are forgotten, and the newest chats that changed are read ahead, each at most once
// in a while. Runs on its own, beside the session's thread read-ahead, with the existing bot calls only.
import { savedChat, withLatestPage, type BotChatCacheScope } from './botChatCache'
import { BotGoneError, BotsNotSharedError, type ComputerBots, type ListBot } from './bots'
import type { ComputerLists, ListsState } from './types'

/** This many recent bot chats (by their last message) are read ahead into the saved copies. */
export const PREFETCH_BOT_CHATS = 2
/** A bot chat is read ahead at most this often; a newer `last.at` than its saved copy is what makes it due. */
export const PREFETCH_BOT_AGAIN_MS = 600_000
/** The page a read-ahead asks for: what the bot chat itself asks for first. */
const PREFETCH_BOT_PAGE = 50

export class BotReadAhead {
  private running = false
  private queued?: ComputerLists
  /** When each bot chat was last read ahead, ms. */
  readonly last = new Map<string, number>()

  constructor(
    private readonly bots: ComputerBots,
    private readonly cache: BotChatCacheScope,
    private readonly open: () => boolean,
    private readonly now: () => number = Date.now,
  ) {}

  /** A lists listener. Only live lists name every bot; polled lists (older computers) carry none. */
  listener(state: () => ListsState, current: () => ComputerLists | undefined) {
    return {
      lists: (lists: ComputerLists) => {
        if (state() === 'live') this.run(lists)
      },
      state: (next: ListsState) => {
        const lists = current()
        if (next === 'live' && lists) this.run(lists)
      },
    }
  }

  /** Forgets chats of bots the lists no longer show, then reads the newest changed ones ahead. */
  run(lists: ComputerLists): void {
    const ids = new Set(lists.bots.map((bot) => bot.id))
    void this.cache.retain((id) => ids.has(id))
    if (!this.open()) return
    if (this.running) {
      // Read the newest lists once this batch is done; `due` still spaces each bot out.
      this.queued = lists
      return
    }
    const recent = lists.bots.filter((bot) => bot.last?.at).sort((a, b) => Date.parse(b.last!.at) - Date.parse(a.last!.at)).slice(0, PREFETCH_BOT_CHATS)
    this.running = true
    void this.readAhead(recent).finally(() => {
      this.running = false
      const next = this.queued
      this.queued = undefined
      if (next) this.run(next)
    })
  }

  private due(botId: string): boolean {
    const now = this.now()
    const last = this.last.get(botId)
    if (last !== undefined && now - last < PREFETCH_BOT_AGAIN_MS) return false
    this.last.set(botId, now)
    return true
  }

  private async readAhead(bots: readonly ListBot[]): Promise<void> {
    for (const bot of bots) {
      if (!this.open()) return
      const saved = await this.cache.read(bot.id)
      if (saved && saved.lastAt === bot.last?.at) continue
      if (!this.due(bot.id)) continue
      // Taken before asking: hiding the bot or losing access meanwhile drops what comes back.
      const valid = this.cache.mark(bot.id)
      // Numbered before asking: a refusal purges everything but copies saved from requests that started after it.
      const request = this.cache.begin()
      try {
        const page = await this.bots.chat(bot.id, { limit: PREFETCH_BOT_PAGE })
        if (!valid() || this.cache.outdated(request, bot.id)) continue
        // An open chat may have saved a newer copy meanwhile; add to that one.
        const chat = withLatestPage(this.cache.peek(bot.id) ?? saved, page.messages)
        if (chat.messages.length) this.cache.write(bot.id, savedChat(chat, bot.last?.at), valid, request)
        else await this.cache.refused(request, bot.id)
      } catch (error) {
        if (error instanceof BotsNotSharedError) {
          await this.cache.refused(request)
          return
        }
        if (error instanceof BotGoneError) await this.cache.refused(request, bot.id)
        // Otherwise reading ahead is a convenience; opening the chat asks again.
      }
    }
  }
}
