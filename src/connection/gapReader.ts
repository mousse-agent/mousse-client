// Reading the messages missing between what the phone held of a chat and the newest ones, after it was away for long.
// The chat keeps both parts and joins them itself (a thread by its cursors, a bot's chat by its message numbers).
import { isUnreachable } from './types'

/** Pages read at most to reach what the phone held. */
export const REJOIN_MAX_PAGES = 10

export interface Gap {
  /** Where the newer part starts, which the next page is read before; undefined once nothing is missing. */
  before(): unknown
  /** Reads that page and adds it; absent where pages can't be read. */
  page?: () => Promise<unknown>
  /** Lets go of what is before the missing messages. */
  drop(): void
}

export class GapReader {
  private reading?: Promise<void>

  constructor(private readonly gap: Gap) {}

  /**
   * Reads until the two parts meet. What was held goes only when they cannot: the computer refuses the pages, or there
   * are too many.
   */
  read(): Promise<void> {
    return (this.reading ??= this.join().finally(() => {
      this.reading = undefined
    }))
  }

  private async join(): Promise<void> {
    const { gap } = this
    try {
      for (let page = 0; gap.page && gap.before() !== undefined && page < REJOIN_MAX_PAGES; page += 1) {
        const from = gap.before()
        await gap.page()
        if (gap.before() === from) break
      }
    } catch (error) {
      // The link dropped: the next batch goes on with it.
      if (isUnreachable(error)) return
    }
    if (gap.before() !== undefined) gap.drop()
  }
}
