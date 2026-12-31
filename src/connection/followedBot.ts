// One bot's chat, as its live view gives it (`liveViews.ts`), and the copy of it saved on this phone (`botChatCache.ts`):
// the copy only shows until the computer answers, and is never gone on from.
import { NetError } from '../net/errors'
import type { LiveBatch } from '../net/live'
import type { LiveState } from '../net/liveReader'
import { GapReader } from './gapReader'
import { joinPage, savedChat, upsertMessages, type BotChatCacheScope } from './botChatCache'
import { asksOwner, BotGoneError, BotsNotSharedError, BotUsageRefusedError, parseBot, parseBotMessage, parseChatPage, parseTalkUsage, type BotChatMessage, type BotChatPage, type BotTalkUsage, type ListBot } from './bots'
import { accessEnded, viewFailed, type LiveModel } from './liveViews'

/**
 * A text the bot's chat turn writes: the chat shows it, and voice chat says it, before it is posted
 * (`BotChatMessage.streamedAs`), and as the same one after.
 */
export interface BotLine {
  id: string
  text: string
  /** The owner's message it answers. */
  answers?: string
  /** Its turn. */
  turn?: string
  /** When its words began, on the computer's clock. */
  at?: string
  /** The turn went on after it, to a step: its words are whole. */
  whole?: true
}

/** A bot's chat as it shows. */
export interface BotChatShown {
  /** Undefined while the phone has nothing of it, and once it may not read it (any more). */
  messages?: BotChatMessage[]
  /** What the bot asked and its owner has not answered, however old, also what is not in the chat yet (`waiting`). */
  open?: readonly BotChatMessage[]
  /** Older messages are on the computer. */
  hasMore: boolean
  /** Messages in the middle are still being read: the newest page starts after all the phone held. */
  missing?: true
  /** The bot's row as the computer has it now; only while the view is live. */
  bot?: ListBot
  /** What the bot's chat turn writes, oldest first, and the messages above as they were written. */
  lines?: readonly BotLine[]
  state: LiveState
  /** The computer answered but did not give the chat, or is offline. */
  failed?: true
  /** Why the messages shown stay as they were, when the computer answered but gave no newer ones. */
  problem?: string
}

/** The pages read to reach what the phone held before the newest one: the most a computer sends. */
export const REJOIN_BOT_MESSAGES = 100
/** How long after the last change a chat is saved. */
const SAVE_DELAY_MS = 1_000
/** How long a usage is waited for: the computer's answer, and one it is still reading. */
const USAGE_WAIT_MS = 6_000
const TOO_OLD = 'Update Mousse on this computer to see new messages here.'
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The turn of a bot's `chat`, as its row has it. */
const turnOf = (chat: unknown): unknown => (isObject(chat) ? chat.activationId : undefined)

/** Whether a message asks its owner something they have not answered. */
const asksYou = (message: BotChatMessage): boolean => message.waiting === true || asksOwner(message)

export class FollowedBot implements LiveModel {
  private messages?: BotChatMessage[]
  private open: readonly BotChatMessage[] = []
  private hasMore = false
  /** The bot's row as sent, with the status its activity last said. */
  private row: Record<string, unknown> = {}
  private lines: readonly BotLine[] = []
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
  /** Messages a call answered with that the view did not bring yet: they say nothing of the ones before them. */
  private readonly unseen = new Set<string>()
  /** Messages older than those held that came: each goes in with its page, which may have been read before it changed. */
  private readonly early = new Map<string, BotChatMessage>()
  /**
   * What the phone held when the newest page shared nothing with it: it shows in front of `messages` until the pages
   * between are read and the two meet. The computer may have deleted it meanwhile (a clear), so it is not saved.
   */
  private apart?: { messages: BotChatMessage[]; hasMore: boolean }
  private readonly missing: GapReader

  constructor(
    readonly botId: string,
    private readonly saved?: BotChatCacheScope,
    /** Reads the page of messages before a number (`REJOIN_BOT_MESSAGES`). */
    older?: (beforeSeq: number) => Promise<{ messages: BotChatMessage[] }>,
    private readonly read = parseChatPage,
  ) {
    this.missing = new GapReader({
      before: () => (this.apart ? this.messages![0]!.id : undefined),
      ...(older ? { page: () => this.readMissing(older) } : {}),
      drop: () => {
        this.dropHeld()
        this.saveSoon()
        this.emit()
      },
    })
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
    if ('full' in batch) {
      this.replace(batch.full)
      // What is written now.
      const { replies } = batch.full as { replies?: unknown }
      if (Array.isArray(replies)) for (const reply of replies) if (isObject(reply)) this.write(reply)
    } else for (const { type, data } of batch.changes) if (isObject(data)) this.change(type, data)
    this.live = 'live'
    this.error = undefined
    this.confirmed = true
    this.current = this.saved?.mark(this.botId)
    this.given = this.saved?.begin()
    this.saveSoon()
    this.emit()
    if (this.apart) void this.missing.read()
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

  /**
   * Messages a call answered with (one sent, answered or reacted to), before the view brings them. A question that is
   * not open here was answered before the call's answer came, or the view brings it: that is newer.
   */
  put(messages: readonly BotChatMessage[]): void {
    for (const message of messages) {
      if (asksYou(message) && !this.open.some(({ id }) => id === message.id)) continue
      if (!this.take(message)) this.unseen.add(message.id)
    }
    // Until the view is back, what is held may have been deleted: the view brings these messages too.
    if (this.live === 'live') this.saveSoon()
    this.emit()
  }

  /** Puts the page `read` gives for before the oldest message in front. Whether it brought more; one read at a time. */
  async loadOlder(read: (beforeSeq: number) => Promise<{ messages: BotChatMessage[] }>): Promise<boolean> {
    // First the messages missing in the middle: whether those in front are still there shows then.
    if (this.apart) await this.missing.read()
    if (this.apart) return false
    const oldest = this.messages?.[0]?.seq
    if (!this.hasMore || oldest === undefined) return false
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
      this.joinEarly()
      this.saveSoon()
      this.emit()
      return messages.length > 0 && messages[0]!.seq < oldest
    } catch (error) {
      // Asked of a chat cleared or read anew since: its failure is not this chat's.
      if (asked !== this.generation) return false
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
    this.replaceMessages(page)
    const row = isObject(full.bot) ? full.bot : {}
    this.row = { ...row, status: page.live?.activationId === turnOf(row.chat) ? page.live?.status : undefined }
    this.turnEnded()
    // The page's messages and its `open` may each lack what the other has.
    this.open = [...new Map([...page.messages, ...(page.open ?? [])].filter(asksYou).map((message) => [message.id, message])).values()]
  }

  private replaceMessages(page: BotChatPage): void {
    const { messages } = page
    const held = this.messages?.filter(({ id }) => !this.unseen.has(id))
    // Sent after the computer read this page: the view brings them next.
    const newer = messages.length ? (this.messages ?? []).filter(({ id, seq }) => this.unseen.has(id) && seq > messages.at(-1)!.seq) : []
    this.unseen.clear()
    this.early.clear()
    if (messages.length && held?.length) {
      const joined = joinPage(held, messages)
      if (joined) this.messages = joined
      else {
        this.apart ??= { messages: held, hasMore: this.hasMore }
        this.generation += 1
        this.show(messages, true)
      }
      this.meet(messages)
    } else {
      this.empty()
      this.show(messages, messages.length > 0)
      // The chat was cleared on the computer: the phone's copy goes too.
      if (!messages.length) this.saved?.remove(this.botId)
    }
    this.messages = upsertMessages(this.messages!, newer)
    for (const { id } of newer) this.unseen.add(id)
  }

  /** Joins what was held to the messages read since, once `page` (the oldest of them) reaches it. */
  private meet(page: readonly BotChatMessage[]): void {
    const { apart } = this
    if (!apart) return
    const joined = joinPage(apart.messages, page)
    if (!joined) return
    this.messages = [...joined.slice(0, -page.length), ...this.messages!]
    this.hasMore = apart.hasMore
    this.apart = undefined
  }

  /** Reads the page before the newer part. When nothing older is left, what was held was deleted. */
  private async readMissing(older: (beforeSeq: number) => Promise<{ messages: BotChatMessage[] }>): Promise<void> {
    const asked = this.generation
    const before = this.messages![0]!
    const { messages } = await older(before.seq)
    // Another whole state came meanwhile, or the chat went.
    if (asked !== this.generation || this.messages?.[0]?.id !== before.id) return
    if (!messages.length) this.dropHeld()
    else {
      // What the view brought while the page was read is newer than the page.
      this.messages = upsertMessages(messages, this.messages)
      this.meet(messages)
      this.joinEarly()
    }
    this.saveSoon()
    this.emit()
  }

  /** Puts the messages that came before their page where it has now brought the chat to. */
  private joinEarly(): void {
    const from = this.hasMore ? this.messages![0]!.seq : -Infinity
    const reached = [...this.early.values()].filter(({ seq }) => seq >= from)
    for (const { id } of reached) this.early.delete(id)
    this.messages = upsertMessages(this.messages!, reached)
  }

  /** Lets go of what is before the missing messages. */
  private dropHeld(): void {
    this.generation += 1
    this.apart = undefined
  }

  /** Adds a message, or its newer copy. Whether it was held already, or is not in the chat yet (`waiting`). */
  private take(message: BotChatMessage): boolean {
    if (asksYou(message) || this.open.some(({ id }) => id === message.id)) {
      this.open = [...this.open.filter(({ id }) => id !== message.id), ...(asksYou(message) ? [message] : [])]
    }
    if (message.waiting) return true
    const { apart } = this
    const at = apart?.messages.findIndex(({ id }) => id === message.id) ?? -1
    if (at >= 0) {
      apart!.messages = apart!.messages.map((held, index) => (index === at ? message : held))
      return true
    }
    const held = this.messages ?? []
    // In front here, the next page would start at it and skip the messages between.
    if (this.hasMore && held.length && message.seq < held[0]!.seq) {
      this.early.set(message.id, message)
      return true
    }
    this.messages = upsertMessages(held, [message])
    return this.messages.length === held.length
  }

  private empty(): void {
    this.generation += 1
    this.lines = []
    this.open = []
    this.messages = undefined
    this.hasMore = false
    this.apart = undefined
    this.unseen.clear()
    this.early.clear()
  }

  private change(type: string, data: Record<string, unknown>): void {
    const { row } = this
    const turn = turnOf(row.chat)
    if (type === 'bots.message') {
      const message = parseBotMessage(data.message)
      if (!message) return
      this.take(message)
      this.unseen.delete(message.id)
      if (message.kind === 'error' && message.activationId === turn) this.turnEnded()
    } else if (type === 'bots.reply') {
      this.write(data)
    } else if (type === 'bots.changed' && isObject(data.bot)) {
      const same = turnOf(data.bot.chat) === turn
      this.row = { ...data.bot, status: same ? row.status : undefined }
      if (!same) this.turnEnded()
      // A bot with no last message has an empty chat: it was cleared on the computer.
      if (!data.bot.last && this.messages?.length) {
        this.empty()
        this.show([], false)
        this.saved?.remove(this.botId)
      }
    } else if (type === 'bots.activity' && data.activationId === turn) {
      // What its work does beside the chat is not what the chat's turn does.
      this.row = { ...row, activity: data.chip, status: data.status ?? (data.chip ? row.status : undefined) }
    }
  }

  /** Words of the bot's chat turn as it writes them (`bots.reply`); a turn that answers another bot is not for the owner. */
  private write({ messageId: id, text, role, kind = 'message', botMessageActivationId, answers, timestamp }: Record<string, unknown>): void {
    const { chat } = this.row
    if (typeof id !== 'string' || !isObject(chat) || chat.fromBot || botMessageActivationId) return
    if (role !== 'assistant' || kind !== 'message') {
      if (this.lines.some(({ whole }) => !whole)) this.lines = this.lines.map((line) => ({ ...line, whole: true as const }))
      return
    }
    if (typeof text !== 'string' || !text.trim()) return
    const line: BotLine = {
      id, text,
      ...(typeof answers === 'string' ? { answers } : {}),
      ...(typeof chat.activationId === 'string' ? { turn: chat.activationId } : {}),
      ...(typeof timestamp === 'string' ? { at: timestamp } : {}),
    }
    const held = this.lines.some((other) => other.id === id)
    this.lines = held ? this.lines.map((other) => (other.id === id ? line : other)) : [...this.lines, line]
  }

  /** What the turn wrote and never posted is gone with it. */
  private turnEnded(): void {
    const posted = new Set(this.messages?.map(({ streamedAs }) => streamedAs))
    this.lines = this.lines.filter(({ id }) => posted.has(id))
  }

  private show(messages: BotChatMessage[], hasMore: boolean): void {
    this.messages = messages
    this.hasMore = hasMore
  }

  /** This phone may not read it (any more): nothing of it stays, nor of the computer's other bots with `all`. */
  private withdraw(all: boolean): void {
    this.empty()
    this.confirmed = false
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    const { saved } = this
    if (saved) void saved.refused(saved.begin(), all ? undefined : this.botId)
  }

  private shown(): BotChatShown {
    const { apart, live: state } = this
    const hasMore = apart ? apart.hasMore : this.hasMore
    const messages = apart ? [...apart.messages, ...this.messages!] : this.messages
    const bot = state === 'live' ? parseBot(this.row) : undefined
    const failed = !messages && (state === 'refused' || state === 'offline' || this.error !== undefined)
    const problem = !messages ? undefined : state === 'refused' ? TOO_OLD : viewFailed(this.error) ? 'The computer could not read this chat.' : undefined
    return { ...(messages ? { messages } : {}), ...(this.open.length ? { open: this.open } : {}), hasMore, ...(apart ? { missing: true as const } : {}), state, ...(bot ? { bot } : {}), ...(this.lines.length ? { lines: this.lines } : {}), ...(failed ? { failed } : {}), ...(problem ? { problem } : {}) }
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
