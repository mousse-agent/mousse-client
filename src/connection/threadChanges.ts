// Pins, archives and renames of one computer's threads that it does not have yet. A change shows at once and is saved,
// so it survives a restart of the app; it goes to the computer now, or once the computer is back. Only the newest value
// of each field counts: this is what the thread should be, not a list of steps, so it is no part of the outbox, which
// sends messages in order and gives up after a minute.
import type { ThreadActions } from './threadActions'
import { limiter, serializer } from './turns'
import { isUnreachable, type ComputerLists, type ListThread } from './types'

export interface ThreadChange {
  title?: string
  pinned?: boolean
  settled?: boolean
}

/** A change as saved. `seen`: when the thread last changed as the phone knew it when the person archived it. */
export interface KeptThreadChange extends ThreadChange {
  seen?: number
  /** Sent once with no answer: the computer may have it, so taking it back must be sent too. */
  tried?: true
}
export type KeptThreadChanges = Record<string, KeptThreadChange>

/** Archive first: the computer unpins an archived thread. */
const FIELDS = ['settled', 'pinned', 'title'] as const
type Field = (typeof FIELDS)[number]

/** Changes in flight at once on one computer; its session holds at most 64 requests. */
const AT_ONCE = 8

/** A computer that is there but gives no answer is asked again after this long. */
export const THREAD_CHANGE_RETRY_MS = 10_000

/** Saved changes read back; whatever has another shape is left out. */
export function keptThreadChanges(value: unknown): KeptThreadChanges {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).flatMap(([threadId, saved]) => {
    if (typeof saved !== 'object' || saved === null) return []
    const { title, pinned, settled, seen, tried } = saved as Record<string, unknown>
    const change: KeptThreadChange = {
      ...(typeof title === 'string' && title ? { title } : {}),
      ...(typeof pinned === 'boolean' ? { pinned } : {}),
      ...(typeof settled === 'boolean' ? { settled } : {}),
      ...(typeof seen === 'number' ? { seen } : {}),
      ...(tried === true ? { tried } : {}),
    }
    return FIELDS.some((field) => change[field] !== undefined) ? [[threadId, change]] : []
  }))
}

export interface ThreadChangesOptions {
  saved: KeptThreadChanges
  save(changes: KeptThreadChanges): void
  /** The computer's thread actions while its link is open. */
  menu(): ThreadActions | undefined
  /** The lists as the computer last gave them. */
  lists(): ComputerLists | undefined
  /** The computer has this now: its lists may say so a moment later. */
  taken(threadId: string, change: ThreadChange): void
  /** What `over` answers changed. */
  changed(): void
}

/** An archived thread is not pinned, on the computer as here. */
const rowOf = (change: ThreadChange): ThreadChange => (change.settled ? { ...change, pinned: false } : change)

export class ThreadChanges {
  private kept: KeptThreadChanges
  /** Threads with a change on its way for the first time: they do not say that they wait. */
  private readonly asking = new Map<string, number>()
  private readonly inTurn = serializer()
  private readonly limit = limiter(AT_ONCE)
  private drawn?: { lists: ComputerLists; shown: ComputerLists }
  private sending = false
  private again = false
  private retry?: ReturnType<typeof setTimeout>

  constructor(private readonly options: ThreadChangesOptions) {
    this.kept = options.saved
  }

  /** The lists with the changes on their way over them; the same object until either changes. */
  over(lists: ComputerLists): ComputerLists {
    if (!Object.keys(this.kept).length) return lists
    if (this.drawn?.lists !== lists) {
      const threads = lists.threads.map((thread): ListThread => {
        const kept = this.kept[thread.id]
        if (!kept) return thread
        const { seen: _seen, tried: _tried, ...change } = kept
        return { ...thread, ...rowOf(change), ...(this.asking.has(thread.id) ? {} : { unsent: true as const }) }
      })
      this.drawn = { lists, shown: { ...lists, threads } }
    }
    return this.drawn.shown
  }

  /**
   * Changes a thread. Resolves once the computer has it, or once it is kept for a computer out of reach; rejects with
   * the computer's refusal, and the thread shows as it was. `force` (Stop and archive) is never kept: what it would stop
   * later is not what the person saw.
   */
  async change<K extends Field>(threadId: string, field: K, value: NonNullable<ThreadChange[K]>, force = false): Promise<void> {
    const menu = this.options.menu()
    if (force && !menu) throw new Error('The computer can’t be reached right now.')
    const kept = this.kept[threadId]
    const { [field]: before, ...others } = kept ?? {}
    const thread = this.threadOf(threadId)
    // Taken back before it went: the computer never hears of it.
    if (before !== undefined && !kept?.tried && !this.asking.has(threadId) && !this.sending && thread?.[field] === value) {
      this.put(threadId, others)
      return
    }
    const next: KeptThreadChange = { ...others, [field]: value }
    if (field === 'settled' && value) {
      delete next.pinned
      if (thread) next.seen = thread.updatedAt
    }
    if (menu) this.asking.set(threadId, (this.asking.get(threadId) ?? 0) + 1)
    this.put(threadId, next)
    if (!menu) return
    try {
      await this.send(threadId, field, menu, force)
    } finally {
      const left = this.asking.get(threadId)! - 1
      if (left) this.asking.set(threadId, left)
      else this.asking.delete(threadId)
      this.redraw()
    }
  }

  /**
   * The computer is back and its lists are as they are now: sends what waited. It asks nothing and reports no refusal,
   * long after the tap; the thread then shows as the computer has it.
   */
  async flush(): Promise<void> {
    if (this.sending) {
      this.again = true
      return
    }
    clearTimeout(this.retry)
    this.sending = true
    try {
      do {
        this.again = false
        for (const threadId of Object.keys(this.kept)) {
          if (this.asking.has(threadId)) continue
          this.settleWith(threadId)
          for (const field of FIELDS) {
            const menu = this.options.menu()
            if (!menu) return
            if (this.kept[threadId]?.[field] !== undefined) await this.send(threadId, field, menu, false).catch(() => undefined)
          }
        }
      } while (this.again)
    } finally {
      this.sending = false
    }
  }

  /** This phone may no longer change the computer's threads. */
  clear(): void {
    this.dispose()
    this.kept = {}
    this.redraw()
  }

  dispose(): void {
    clearTimeout(this.retry)
  }

  private threadOf(threadId: string): ListThread | undefined {
    return this.options.lists()?.threads.find((thread) => thread.id === threadId)
  }

  /** Drops what no longer makes sense for the thread as it is on the computer now. */
  private settleWith(threadId: string): void {
    const thread = this.threadOf(threadId)
    const kept = this.kept[threadId]
    if (!thread || !kept) return
    // It did something since that nobody has looked at, or still works: archived now, that would be missed.
    if (kept.settled && thread.updatedAt > (kept.seen ?? Infinity) && this.options.lists()?.status[threadId]) this.drop(threadId, 'settled', true)
    // Archived there meanwhile: an archived thread has no pin.
    if (kept.pinned && thread.settled && kept.settled === undefined) this.drop(threadId, 'pinned', true)
  }

  private send(threadId: string, field: Field, menu: ThreadActions, force: boolean): Promise<void> {
    return this.inTurn(threadId, () => this.limit(async () => {
      const kept = this.kept[threadId]
      const value = kept?.[field]
      // Taken back, or already sent with a change made just after it.
      if (value === undefined) return
      try {
        if (field === 'settled') await menu.archive(threadId, value as boolean, force)
        else if (field === 'pinned') await menu.pin(threadId, value as boolean)
        else await menu.rename(threadId, value as string)
      } catch (error) {
        if (isUnreachable(error) && !force) {
          const now = this.kept[threadId]
          if (now) this.put(threadId, { ...now, tried: true })
          return this.later()
        }
        this.drop(threadId, field, value)
        throw error
      }
      this.options.taken(threadId, rowOf({ [field]: value }))
      this.drop(threadId, field, value)
    }))
  }

  /** Asks again in a while when the link stays open; a link that opens again asks by itself. */
  private later(): void {
    clearTimeout(this.retry)
    this.retry = setTimeout(() => { if (this.options.menu()) void this.flush() }, THREAD_CHANGE_RETRY_MS)
  }

  /** Done with `value`, unless the person changed it again meanwhile. */
  private drop(threadId: string, field: Field, value: ThreadChange[Field]): void {
    const { [field]: kept, ...others } = this.kept[threadId] ?? {}
    if (kept === value) this.put(threadId, others)
  }

  private put(threadId: string, change: KeptThreadChange): void {
    const { [threadId]: _before, ...rest } = this.kept
    const { seen, ...others } = change
    this.kept = FIELDS.some((field) => change[field] !== undefined)
      ? { ...rest, [threadId]: { ...others, ...(change.settled && seen !== undefined ? { seen } : {}) } }
      : rest
    this.options.save(this.kept)
    this.redraw()
  }

  private redraw(): void {
    this.drawn = undefined
    this.options.changed()
  }
}
