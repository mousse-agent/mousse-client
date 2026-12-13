// Finding a message far back in a thread (a quote tapped on an old reply): older pages are read back to back, in big
// pages, until the message is among the thread's items. Nothing is drawn meanwhile: the thread is drawn once, at the end.

/** Messages in each page read while looking: the most a computer sends in one page (`thread.messages` `limit`). */
export const SEEK_PAGE_LIMIT = 500
/** Pages read before giving up: 5000 messages back. */
export const SEEK_MAX_PAGES = 10

export type SeekResult = 'found' | 'end' | 'cap' | 'failed'

export interface SeekSource {
  /** Whether the message is among the items the phone holds now. */
  has(): boolean
  /** Whether an older page can be read. */
  loadable(): boolean
  /** Something that changes when a page comes in (how many are left, the oldest id). */
  progress(): string
  /** Reads one older page; resolves once its items are held (not drawn). */
  load(limit: number): Promise<void>
}

export async function seekEarlier(source: SeekSource, maxPages = SEEK_MAX_PAGES): Promise<SeekResult> {
  for (let pages = 0; ; pages += 1) {
    if (source.has()) return 'found'
    if (!source.loadable()) return 'end'
    if (pages >= maxPages) return 'cap'
    const at = source.progress()
    try {
      await source.load(SEEK_PAGE_LIMIT)
    } catch {
      return 'failed'
    }
    // A read that brought nothing new: nothing older can be had now.
    if (!source.has() && source.progress() === at) return 'end'
  }
}
