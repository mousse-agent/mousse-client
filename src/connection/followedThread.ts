// One open thread, as its live view gives it (`liveViews.ts`), and the copy of it saved on this phone: the copy only
// shows until the computer answers, and is never gone on from.
import type { NetError } from '../net/errors'
import type { LiveBatch } from '../net/live'
import type { LiveState } from '../net/liveReader'
import { newId } from '../net/canonical'
import { markThreadOpen } from '../perf/threadOpen'
import { accessEnded, viewFailed, type LiveModel } from './liveViews'
import type { ChatItem, ThreadDisplayState } from './types'
import { ThreadProjection } from './threadProjection'
import { isUnreachable } from './types'
import { mayKeepThread, type CachedThread, type ThreadCacheScope } from './threadCache'

export type ItemsListener = (items: ChatItem[], state?: ThreadDisplayState) => void

/** How long after the last change a followed thread is saved. */
export const THREAD_SAVE_DELAY_MS = 1_000
/** Pages read to reach what the phone held before the computer's whole state started after it, and how large each is: the most a computer sends. */
export const REJOIN_MAX_PAGES = 10
export const REJOIN_PAGE_MESSAGES = 500
const NO_ACCESS = 'It was deleted, or this computer no longer lets this phone open it.'
const TOO_OLD = 'Update Mousse on this computer to open its threads here.'

export class FollowedThread implements LiveModel {
  readonly projection: ThreadProjection
  private readonly listeners = new Set<ItemsListener>()
  private live: LiveState = 'loading'
  private accessError?: string
  private problem?: string
  /** The computer's own state is in the projection, or access ended: a saved copy read late changes nothing. */
  private answered = false
  /** Whether a copy of the thread, as the computer last described it, may be saved here. */
  private mayKeep = false
  private saveTimer?: ReturnType<typeof setTimeout>
  /** The read of an older page that runs. */
  private earlier?: Promise<void>
  private rejoining = false

  constructor(
    readonly threadId: string,
    private readonly cache?: ThreadCacheScope,
    /** Reads the page of messages before a cursor (`REJOIN_PAGE_MESSAGES`). */
    private readonly older?: (before: string) => Promise<unknown>,
  ) {
    this.projection = new ThreadProjection(threadId)
    // Memory first, without waiting, so a recent thread draws on the first frame.
    const held = cache?.peek(threadId)
    if (held) this.restore(held, 'memory')
    else
      void cache?.read(threadId).then((saved) => {
        if (saved && !this.answered && this.restore(saved, 'saved')) this.emit()
      })
  }

  private restore(saved: CachedThread, from: 'memory' | 'saved'): boolean {
    if (!this.projection.restore(saved.state)) return false
    markThreadOpen(this.threadId, 'saved', from)
    return true
  }

  apply(batch: LiveBatch): void {
    if ('full' in batch) this.projection.replace(batch.full)
    const changed = 'full' in batch || batch.changes.map((change) => this.projection.change(change)).includes(true)
    markThreadOpen(this.threadId, 'answered', 'computer')
    this.answered = true
    const again = this.live !== 'live' || this.accessError !== undefined
    this.live = 'live'
    this.accessError = undefined
    this.problem = undefined
    const told = 'full' in batch ? [batch.full] : batch.changes.filter((change) => change.type === 'thread.metadata').map((change) => change.data)
    if (told.length) {
      this.mayKeep = mayKeepThread((told.at(-1) as { thread?: unknown } | undefined)?.thread)
      if (!this.mayKeep) this.dropCopy()
    }
    if (changed || told.length) this.saveSoon()
    if (changed || again) this.emit()
    if (this.projection.broken) void this.rejoin()
  }

  /**
   * The whole state started after all the phone held: the pages between are read, so both are one thread again. What was
   * held goes only when they cannot be: the computer refuses them, or there are too many.
   */
  private async rejoin(): Promise<void> {
    if (this.rejoining) return
    this.rejoining = true
    try {
      for (let page = 0; this.older && this.projection.broken && page < REJOIN_MAX_PAGES; page += 1) {
        const from = this.projection.earlierBefore
        await this.loadEarlier(this.older)
        if (this.projection.earlierBefore === from) break
      }
    } catch (error) {
      // The link dropped: the next batch goes on with it.
      if (isUnreachable(error)) return
    } finally {
      this.rejoining = false
    }
    if (!this.projection.broken) return
    this.projection.dropApart()
    this.emit()
  }

  changed(state: LiveState, error?: NetError): void {
    // `apply` told of it with what it brought.
    if (state === 'live') return
    this.live = state
    if (state === 'refused' && accessEnded(error)) return this.withdraw()
    // A computer out of reach is what the connection notice says; anything else is said here.
    this.problem = state === 'refused' ? TOO_OLD : viewFailed(error) ? 'The computer could not read it.' : undefined
    this.emit()
  }

  left(): void {
    if (this.saveTimer) this.save()
  }

  /** Shows the thread to `listener` now and after every change. */
  add(listener: ItemsListener): () => void {
    this.listeners.add(listener)
    listener(this.items(), this.display())
    return () => this.listeners.delete(listener)
  }

  /** This phone no longer has the thread: nothing of it stays. */
  withdraw(): void {
    this.answered = true
    this.dropCopy()
    this.accessError = NO_ACCESS
    this.emit()
  }

  /** Shows a phone-only error line, for example a reply that failed after it was sent. */
  report(text: string): void {
    this.projection.addLocal({ id: `local-${newId('rpc')}`, role: 'system', text, createdAt: Date.now(), status: 'error' })
    this.emit()
  }

  /** Drops an answered request at once; the computer's own list says so too as it takes the answer. */
  settle(requestId: string): void {
    this.projection.questions = this.projection.questions.filter((entry) => entry.requestId !== requestId)
    this.emit()
  }

  /** Puts the page of messages `read` gives for before the oldest one in front (`ThreadProjection.prependEarlier`). One read at a time. */
  loadEarlier(read: (before: string) => Promise<unknown>): Promise<void> {
    const before = this.projection.earlierBefore
    if (!before) return Promise.resolve()
    this.earlier ??= read(before)
      .then((page) => {
        if (this.projection.prependEarlier(before, page)) this.emit()
      })
      .finally(() => {
        this.earlier = undefined
      })
    return this.earlier
  }

  private items(): ChatItem[] {
    return this.accessError ? [] : this.projection.items()
  }

  private display(): ThreadDisplayState {
    if (this.accessError) return { questions: [], live: this.live, accessError: this.accessError }
    return { ...this.projection.state(), ...(this.live !== 'live' ? { live: this.live } : {}), ...(this.problem ? { problem: this.problem } : {}) }
  }

  private emit(): void {
    if (!this.listeners.size) return
    const items = this.items()
    const state = this.display()
    for (const listener of [...this.listeners]) listener(items, state)
  }

  private dropCopy(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    this.cache?.remove(this.threadId)
  }

  private saveSoon(): void {
    if (this.cache && this.mayKeep) this.saveTimer ??= setTimeout(() => this.save(), THREAD_SAVE_DELAY_MS)
  }

  private save(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    this.cache?.write(this.threadId, { state: this.projection.saved(), savedAt: Date.now() })
  }
}
