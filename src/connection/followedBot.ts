// One bot's chat, as its live view gives it (`liveViews.ts`), and the copy of it saved on this phone (`botChatCache.ts`):
// the copy only shows until the computer answers, and is never gone on from.
import { NetError } from '../net/errors'
import type { LiveBatch } from '../net/live'
import type { LiveState } from '../net/liveReader'
import { savedChat, upsertMessages, type BotChatCacheScope } from './botChatCache'
import { BotGoneError, BotsNotSharedError, BotUsageRefusedError, parseBot, parseBotMessage, parseChatPage, parseTalkUsage, type BotChatMessage, type BotTalkUsage, type ListBot } from './bots'
import { accessEnded, viewFailed, type LiveModel } from './liveViews'

/** A bot's chat as it shows. */
export interface BotChatShown {
  /** Undefined while the phone has nothing of it, and once it may not read it (any more). */
  messages?: BotChatMessage[]
  /** Older messages are on the computer. */
  hasMore: boolean
  /** The bot's row as the computer has it now; only while the view is live. */
  bot?: ListBot
  state: LiveState
  /** The computer answered but did not give the chat, or is offline. */
  failed?: true
  /** Why the messages shown stay as they were, when the computer answered but gave no newer ones. */
  problem?: string
}

/** How long after the last change a chat is saved. */
const SAVE_DELAY_MS = 1_000
/** How long a usage is waited for: the computer's answer, and one it is still reading. */
const USAGE_WAIT_MS = 6_000
const TOO_OLD = 'Update Mousse on this computer to see new messages here.'
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export class FollowedBot implements LiveModel {
  private messages?: BotChatMessage[]
  private hasMore = false
  /** The bot's row as sent, with the status its activity last said. */
  private row: Record<string, unknown> = {}
  private confirmed = false
  private live: LiveState = 'loading'
  private error?: NetError
  private readonly listeners = new Set<(chat: BotChatShown) => void>()
  /** False once access was taken back (or the chat cleared) since the computer last gave it: then it is not saved. */
  private current?: () => boolean
  /** When that was, among the calls that read chats ahead (`BotChatCacheScope.begin`). */
  private given?: number
  private saveTimer?: ReturnType<typeof setTimeout>
  /** The read of an older page that runs; one for messages that were replaced meanwhile is dropped. */
  private older?: Promise<boolean>
  private generation = 0

  constructor(
    readonly botId: string,
    private readonly saved?: BotChatCacheScope,
    private readonly read = parseChatPage,
  ) {
    const held = saved?.peek(botId)
    if (held?.messages.length) this.show(held.messages, held.hasMore)
    else
      void saved?.read(botId).then((copy) => {
        if (!copy?.messages.length || this.messages || this.confirmed || this.live === 'refused') return
        this.show(copy.messages, copy.hasMore)
        this.emit()
      })
  }

  apply(batch: LiveBatch): void {
    if ('full' in batch) this.replace(batch.full)
    else for (const { type, data } of batch.changes) if (isObject(data)) this.change(type, data)
    this.live = 'live'
    this.error = undefined
    this.confirmed = true
    this.current = this.saved?.mark(this.botId)
    this.given = this.saved?.begin()
    this.saveSoon()
    this.emit()
  }

  changed(state: LiveState, error?: NetError): void {
    // `apply` told of it with what it brought.
    if (state === 'live') return
    this.live = state
    this.error = error
    // `stream_unknown`: this bot is gone or not for this phone; the others, no bot there is.
    if (state === 'refused' && accessEnded(error)) this.withdraw(error!.code !== 'stream_unknown')
    this.emit()
  }

  left(): void {
    if (this.saveTimer) this.save()
  }

  /** Shows the chat to `listener` now and after every change. */
  add(listener: (chat: BotChatShown) => void): () => void {
    this.listeners.add(listener)
    listener(this.shown())
    return () => this.listeners.delete(listener)
  }

  /** Messages a call answered with (one sent, answered or reacted to), before the view brings them. */
  put(messages: readonly BotChatMessage[]): void {
    this.messages = upsertMessages(this.messages ?? [], messages)
    this.saveSoon()
    this.emit()
  }

  /** Puts the page `read` gives for before the oldest message in front. Whether it brought more; one read at a time. */
  loadOlder(read: (beforeSeq: number) => Promise<{ messages: BotChatMessage[] }>): Promise<boolean> {
    const oldest = this.messages?.[0]?.seq
    if (!this.hasMore || oldest === undefined) return Promise.resolve(false)
    this.older ??= this.readOlder(oldest, read).finally(() => {
      this.older = undefined
    })
    return this.older
  }

  private async readOlder(oldest: number, read: (beforeSeq: number) => Promise<{ messages: BotChatMessage[] }>): Promise<boolean> {
    const asked = this.generation
    try {
      const { messages } = await read(oldest)
      if (asked !== this.generation) return false
      // What the view brought while the page was read is newer than the page.
      this.messages = upsertMessages(messages, this.messages!)
      this.hasMore = messages.length > 0
      this.saveSoon()
      this.emit()
      return messages.length > 0 && messages[0]!.seq < oldest
    } catch (error) {
      // The bot is no longer this phone's: its view ends too, and takes the chat away.
      if (error instanceof BotsNotSharedError || error instanceof BotGoneError) return false
      throw error
    }
  }

  /** The usage of the provider the bot talks on, once the computer gave it; one it is still reading is waited for a little. */
  usage(waitMs = USAGE_WAIT_MS): Promise<BotTalkUsage | undefined> {
    return new Promise((resolve, reject) => {
      const look = (late: boolean): boolean => {
        if (this.live === 'refused') {
          // An older computer has no such view: there is no usage to show.
          if (this.error && !accessEnded(this.error)) resolve(undefined)
          else reject(new BotUsageRefusedError(this.botId))
          return true
        }
        if (this.live !== 'live') {
          if (late || this.live === 'offline') reject(new NetError('deadline_exceeded'))
          return late || this.live === 'offline'
        }
        const usage = isObject(this.row.talk) ? parseTalkUsage(this.row.talk.usage) : undefined
        if (!late && usage?.state === 'reading') return false
        resolve(usage)
        return true
      }
      if (look(false)) return
      const done = (): void => {
        clearTimeout(timer)
        this.listeners.delete(listener)
      }
      const listener = (): void => {
        if (look(false)) done()
      }
      const timer = setTimeout(() => {
        look(true)
        done()
      }, waitMs)
      this.listeners.add(listener)
    })
  }

  private replace(full: unknown): void {
    const page = isObject(full) ? this.read(full.page) : undefined
    if (!isObject(full) || !page) throw new Error('The computer sent an unreadable chat.')
    this.row = { ...(isObject(full.bot) ? full.bot : {}), status: page.live?.status }
    const { messages } = page
    const first = messages[0]?.seq
    if (first !== undefined && this.messages?.some((message) => message.seq >= first)) {
      // Pages read before stay in front of the newest one.
      this.messages = [...this.messages.filter((message) => message.seq < first), ...messages]
      return
    }
    this.generation += 1
    this.show(messages, messages.length > 0)
    // The chat was cleared on the computer: the phone's copy goes too.
    if (!messages.length) this.saved?.remove(this.botId)
  }

  private change(type: string, data: Record<string, unknown>): void {
    const { row } = this
    const turn = (of: unknown): unknown => (isObject(of) ? of.activationId : undefined)
    if (type === 'bots.message') {
      const message = parseBotMessage(data.message)
      if (message) this.messages = upsertMessages(this.messages ?? [], [message])
    } else if (type === 'bots.changed' && isObject(data.bot)) {
      this.row = { ...data.bot, status: turn(data.bot.chat) === turn(row.chat) ? row.status : undefined }
    } else if (type === 'bots.activity') {
      this.row = { ...row, activity: data.chip, status: data.status ?? (data.chip ? row.status : undefined) }
    }
  }

  private show(messages: BotChatMessage[], hasMore: boolean): void {
    this.messages = messages
    this.hasMore = hasMore
  }

  /** This phone may not read it (any more): nothing of it stays, nor of the computer's other bots with `all`. */
  private withdraw(all: boolean): void {
    this.generation += 1
    this.messages = undefined
    this.hasMore = false
    this.confirmed = false
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    const { saved } = this
    if (saved) void saved.refused(saved.begin(), all ? undefined : this.botId)
  }

  private shown(): BotChatShown {
    const { messages, hasMore, live: state } = this
    const bot = state === 'live' ? parseBot(this.row) : undefined
    const failed = !messages && (state === 'refused' || state === 'offline' || this.error !== undefined)
    const problem = !messages ? undefined : state === 'refused' ? TOO_OLD : viewFailed(this.error) ? 'The computer could not read this chat.' : undefined
    return { ...(messages ? { messages } : {}), hasMore, state, ...(bot ? { bot } : {}), ...(failed ? { failed } : {}), ...(problem ? { problem } : {}) }
  }

  private emit(): void {
    const shown = this.shown()
    for (const listener of [...this.listeners]) listener(shown)
  }

  private saveSoon(): void {
    if (this.saved && this.confirmed) this.saveTimer ??= setTimeout(() => this.save(), SAVE_DELAY_MS)
  }

  private save(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    if (!this.messages?.length) return
    const last = isObject(this.row.last) && typeof this.row.last.at === 'string' ? this.row.last.at : undefined
    this.saved?.write(this.botId, savedChat({ messages: this.messages, hasMore: this.hasMore }, last), this.current, this.given)
  }
}
