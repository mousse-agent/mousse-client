import { unsentStorage } from '../../storage'
import type { GroupSummary, Send } from './contract'

/**
 * A message written on this phone that no server confirmed yet: the whole request, which never changes, and where it was
 * written. The Group's ID stands for this device's key in it too (docs/phone-spaces.md), so a new enrollment has another.
 */
export type Unsent = {
  input: Send
  myMemberId: string
  /** What its Group and channel were called, for when they are not listed any more. */
  groupName: string
  channelName: string
  /** Its place among those of its account. */
  order: number
  /** Refused: only its writer sends it again. Any other goes on by itself after a restart. */
  held?: true
  /** It may have arrived. */
  maybe?: true
}
type Storage = typeof unsentStorage

const isText = (value: unknown): value is string => typeof value === 'string'
function read(text: string, id: string): Unsent | undefined {
  try {
    const { input, myMemberId, groupName, channelName, order, held, maybe } = JSON.parse(text) as Unsent
    const whole = input.clientMessageId === id && [input.groupId, input.channelId, input.text, myMemberId, groupName, channelName].every(isText)
      && Array.isArray(input.mentions) && input.mentions.every(isText) && Number.isSafeInteger(input.createdAt) && Number.isFinite(order)
    return whole ? { input, myMemberId, groupName, channelName, order, ...(held ? { held } : {}), ...(maybe ? { maybe } : {}) } : undefined
  } catch {
    return undefined
  }
}

/**
 * The unconfirmed messages of one account, each in secure storage from before its first attempt until a receipt or the
 * channel's history confirmed it, or its writer removed it. Nothing else deletes one, and nobody else is told of it.
 */
export class UnsentMessages {
  /** Oldest first, as far as they are read. A new array for each change. */
  messages: readonly Unsent[] = []
  /** Those that are here but do not open, by ID. */
  unreadable: readonly string[] = []
  private readonly listeners = new Set<() => void>()
  private loaded = false
  // One step after the other, so what is said of a message last is what stays saved.
  private last: Promise<unknown> = Promise.resolve()
  /** Not to be sent from here again, but still saved. A confirmed one, sent after a restart, gets the same receipt. */
  private readonly over = new Set<string>()
  /** Changed, but saved as it was before. */
  private readonly unwritten = new Set<string>()

  constructor(private readonly owner: string, private readonly storage: Storage = unsentStorage) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Reads what is saved once, then only what did not work before. Rejects when secure storage can't be read. */
  load(): Promise<void> {
    return this.step(async () => {
      for (const message of this.messages) if (this.unwritten.has(message.input.clientMessageId)) await this.write(message)
      if (this.loaded && !this.unreadable.length && !this.over.size) return
      const known = new Set(this.messages.map(({ input }) => input.clientMessageId))
      const found: Unsent[] = [], unreadable: string[] = []
      for (const id of await this.storage.ids(this.owner)) {
        if (known.has(id)) continue
        if (this.over.has(id)) {
          await this.forget(id).catch(() => undefined)
          continue
        }
        const text = await this.storage.get(this.owner, id).catch(() => '')
        const message = text ? read(text, id) : undefined
        if (message) found.push(message)
        // With no text it never got to the disk: its words stayed in the box, and it was not sent.
        else if (text !== null) unreadable.push(id)
      }
      this.loaded = true
      if (unreadable.length) console.warn(`[groups] ${unreadable.length} unsent messages can not be read now`)
      this.show([...this.messages, ...found], unreadable)
    })
  }

  /** The message is on the disk once this settles. Rejects when it is not. */
  save(message: Omit<Unsent, 'order'>): Promise<Unsent> {
    return this.step(async () => {
      const saved = { ...message, order: Math.max(message.input.createdAt, ...this.messages.map(({ order }) => order + 1)) }
      try {
        await this.put(saved)
      } catch (error) {
        // Its words stay in the box: what did get there must not be sent as well.
        this.over.add(message.input.clientMessageId)
        await this.forget(message.input.clientMessageId).catch(() => undefined)
        throw error
      }
      if (this.loaded) this.show([...this.messages, saved])
      return saved
    })
  }

  /** It was refused, or its writer sends it again. Nothing happens to one that is confirmed or removed. Never rejects. */
  mark(id: string, held: boolean, maybe = false): Promise<void> {
    return this.step(async () => {
      const before = this.messages.find(({ input }) => input.clientMessageId === id)
        // Its account signed out meanwhile (`close`).
        ?? (this.loaded || this.over.has(id) ? undefined : read(await this.storage.get(this.owner, id) ?? '', id))
      if (!before) return
      const { held: _, ...rest } = before
      const next: Unsent = { ...rest, ...(held ? { held } : {}), ...(maybe ? { maybe } : {}) }
      if (this.loaded) this.show(this.messages.map(message => (message === before ? next : message)))
      await this.write(next)
    }).catch(() => undefined)
  }

  /** The server has it. It is never shown or sent from here again. */
  confirmed(id: string): void {
    this.over.add(id)
    this.show(this.messages.filter(({ input }) => input.clientMessageId !== id))
    void this.step(() => this.forget(id)).catch(() => undefined)
  }

  /** Its writer took it back. Rejects while it is still saved, as it could be sent then. */
  remove(id: string): Promise<void> {
    return this.step(async () => {
      await this.forget(id)
      this.show(this.messages.filter(({ input }) => input.clientMessageId !== id), this.unreadable.filter(one => one !== id))
    })
  }

  /** Its account signed out: nothing of it stays in memory. */
  close(): void {
    void this.step(async () => {
      this.loaded = false
      this.show([], [])
    })
  }

  private step<T>(run: () => Promise<T>): Promise<T> {
    const done = this.last.then(run)
    this.last = done.catch(() => undefined)
    return done
  }

  private show(messages: readonly Unsent[], unreadable = this.unreadable) {
    this.messages = messages.filter(({ input }) => !this.over.has(input.clientMessageId)).sort((a, b) => a.order - b.order)
    this.unreadable = unreadable
    for (const listener of [...this.listeners]) listener()
  }

  private put(message: Unsent) {
    return this.storage.set(this.owner, message.input.clientMessageId, JSON.stringify(message))
  }

  private async write(message: Unsent) {
    const id = message.input.clientMessageId
    this.unwritten.add(id)
    await this.put(message).then(() => this.unwritten.delete(id), () => undefined)
  }

  private async forget(id: string) {
    await this.storage.remove(this.owner, id)
    this.over.delete(id)
    this.unwritten.delete(id)
  }
}

// One for each account, as what is said of a message may come after its account signed out.
const accounts = new Map<string, UnsentMessages>()
/** The unconfirmed messages of whoever is signed in now. Those of anyone else leave the memory. */
export function openUnsent(owner?: string): UnsentMessages | undefined {
  for (const [other, messages] of accounts) if (other !== owner) messages.close()
  if (!owner) return undefined
  const messages = accounts.get(owner) ?? new UnsentMessages(owner)
  accounts.set(owner, messages)
  return messages
}

// Behind a session's request function, as the saved Groups (`groupsScopeOf`): a chat keeps what it sends for the sign-in
// that asks. A source of its own (a preview) has none, and its messages are in memory only.
const stores = new WeakMap<object, UnsentMessages>()
export function bindUnsent(request: object, messages: UnsentMessages) { stores.set(request, messages) }
export function unsentOf(request: object) { return stores.get(request) }

/** The listed Group a message can go to: the same membership, and its channel is there. */
export function placeOf({ input, myMemberId }: Unsent, groups: readonly GroupSummary[]): GroupSummary | undefined {
  return groups.find(group => group.groupId === input.groupId && !group.unreachable && !group.discovered
    && group.myMemberId === myMemberId && group.channels.some(({ channelId }) => channelId === input.channelId))
}
