// The live views one computer is read through (docs/connection.md): one `LiveReader` per thing the app follows (the
// lists, a thread, a terminal, a bot's chat), over whichever link to the computer there is now. They outlive links: a
// view whose link went away keeps what it shows and goes on from its last whole batch on the next one.
import { subjectKey, type LiveBatch, type LiveChange, type LiveSubject } from '../net/live'
import { LiveReader, type LiveState } from '../net/liveReader'
import type { NetError } from '../net/errors'
import type { SessionLink } from '../net/session'
import { isUnreachable } from './types'

const NO_ACCESS = new Set(['forbidden', 'policy_denied', 'stream_unknown', 'revoked', 'computer_forbidden', 'computer_not_used'])
/** Whether a view ended because this phone may not read it (any more), or it is gone: nothing of it stays here then. */
export const accessEnded = (error: NetError | undefined): boolean => error !== undefined && NO_ACCESS.has(error.code)

/** Whether the computer answered that it could not give a view: neither busy nor out of reach, which pass by themselves. */
export const viewFailed = (error: NetError | undefined): boolean => error !== undefined && error.code !== 'rate_limited' && !isUnreachable(error)

/** What a view shows, as its batches make it. */
export interface LiveModel {
  /** Takes a batch, or throws when it cannot be shown. `live`: the view was live before it, so its changes are new. */
  apply(batch: LiveBatch, live: boolean): void
  notice?(change: LiveChange): void
  changed?(state: LiveState, error?: NetError): void
  /** Nobody follows it any more; it may be followed again. */
  left?(): void
}

/** Told with a view's notices each time it catches up or starts over: what notices tell of may have changed unseen. */
export const VIEW_LIVE = 'view.live'
/** Views nobody follows any more that keep what they show and where they were, to go on from when followed again. */
const KEPT_VIEWS = 4

interface View {
  subject: LiveSubject
  reader: LiveReader
  model: LiveModel
  followers: number
  /** Hands the next link to the attempt that waits for one. */
  linked?: (link: SessionLink) => void
}

export class LiveViews {
  private link?: SessionLink
  private online = true
  private readonly views = new Map<string, View>()
  private readonly hearers = new Map<string, Set<(change: LiveChange) => void>>()

  /** The link there is now. */
  get current(): SessionLink | undefined {
    return this.link
  }

  /** The link to read over from now on. */
  attach(link: SessionLink): void {
    this.link = link
    this.online = true
    link.onClose(() => {
      if (this.link === link) this.link = undefined
      // The views left on it go on over the one that took its place.
      else for (const view of [...this.views.values()]) view.reader.statusChanged()
    })
    for (const view of [...this.views.values()]) {
      const linked = view.linked
      view.linked = undefined
      if (linked) linked(link)
      else view.reader.statusChanged()
    }
  }

  /** What the computer's own status says; a link that dropped says nothing about it. */
  setOnline(online: boolean): void {
    if (this.online === online) return
    this.online = online
    for (const view of [...this.views.values()]) {
      if (!online) view.linked = undefined
      view.reader.statusChanged()
    }
  }

  /** Lets go of the threads nobody follows that left the lists: nothing of one stays in memory. */
  retainThreads(kept: ReadonlySet<string>): void {
    for (const [key, view] of [...this.views])
      if (!view.followers && view.subject.kind === 'thread' && !kept.has(view.subject.threadId!)) this.drop(key, view)
  }

  /** What this phone may read on the computer changed: what was refused is asked for again, and what waits goes on now. */
  accessChanged(): void {
    for (const view of [...this.views.values()]) view.reader.statusChanged()
  }

  /** Follows `subject` until `release`; one followed already is shared. One that waits or was refused is asked for again now. */
  follow<M extends LiveModel>(subject: LiveSubject, make: () => M): { model: M; release(): void } {
    const key = subjectKey(subject)
    let view = this.views.get(key)
    if (view) {
      view.followers += 1
      view.reader.statusChanged()
    } else view = this.start(key, subject, make())
    const followed = view
    let released = false
    return {
      model: followed.model as M,
      release: () => {
        if (released) return
        released = true
        followed.followers -= 1
        // Not at once: a screen that lets go of it to follow it again (its session was replaced) never closes it.
        queueMicrotask(() => {
          if (!followed.followers && this.views.get(key) === followed) this.leave(key, followed)
        })
      },
    }
  }

  /** What `subject`'s view shows, while something follows it. */
  model<M extends LiveModel>(subject: LiveSubject): M | undefined {
    const view = this.views.get(subjectKey(subject))
    return view?.followers ? (view.model as M) : undefined
  }

  /** The notices of `subject`'s view while something follows it, and `VIEW_LIVE`. Hearing them does not follow it. */
  hear(subject: LiveSubject, listener: (change: LiveChange) => void): () => void {
    const key = subjectKey(subject)
    const heard = this.hearers.get(key) ?? new Set()
    this.hearers.set(key, heard.add(listener))
    return () => {
      heard.delete(listener)
      if (!heard.size && this.hearers.get(key) === heard) this.hearers.delete(key)
    }
  }

  /** Ends every view: the computer is no longer read. */
  close(): void {
    for (const [key, view] of [...this.views]) this.drop(key, view)
    this.hearers.clear()
    this.link = undefined
  }

  private start(key: string, subject: LiveSubject, model: LiveModel): View {
    const tell = (change: LiveChange): void => {
      for (const listener of [...(this.hearers.get(key) ?? [])]) listener(change)
    }
    const reader: LiveReader = new LiveReader({
      open: async (handlers) => (await this.linked(view)).view(subject, handlers),
      online: () => this.online && view.followers > 0,
      apply: (batch, live) => {
        model.apply(batch, live)
        if (live && 'full' in batch) tell({ type: VIEW_LIVE, data: undefined })
      },
      notice: (change) => {
        model.notice?.(change)
        tell(change)
      },
      changed: (state) => {
        model.changed?.(state, reader.error)
        if (state === 'live') tell({ type: VIEW_LIVE, data: undefined })
      },
    })
    const view: View = { subject, reader, model, followers: 1 }
    this.views.set(key, view)
    reader.start()
    return view
  }

  /** The open link, or the next one. */
  private linked(view: View): Promise<SessionLink> {
    if (this.link?.state === 'open') return Promise.resolve(this.link)
    return new Promise((resolve) => {
      view.linked = resolve
    })
  }

  private leave(key: string, view: View): void {
    view.linked = undefined
    view.model.left?.()
    if (view.reader.state === 'refused') return this.drop(key, view)
    view.reader.statusChanged()
    // Kept as the newest of those nobody follows.
    this.views.delete(key)
    this.views.set(key, view)
    const kept = [...this.views].filter(([, held]) => !held.followers)
    for (const [oldest, held] of kept.slice(0, Math.max(0, kept.length - KEPT_VIEWS))) this.drop(oldest, held)
  }

  private drop(key: string, view: View): void {
    this.views.delete(key)
    view.linked = undefined
    view.reader.close()
  }
}
