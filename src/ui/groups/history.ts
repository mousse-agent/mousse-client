import { isMessage, type Message, type Page } from './contract'

/** A run of a channel's messages with no gap. Messages never change once sent; only retention (`floor`) removes them. */
export type History = Pick<Page, 'head' | 'floor' | 'messages'>

/** Older pages read to close a gap to the messages shown, as the desktop. */
export const GAP_PAGES = 4
/** How long a chat reads older pages at most, so a server that does not answer never holds the newest messages back. */
export const GAP_MS = 10_000
/**
 * How long a read of a chat's newest messages holds the next one back. The phone's own code gives a read up after 30
 * seconds; this is for a call that never comes back at all.
 */
export const READ_MS = 35_000
/**
 * How long what the person reads stays on screen while a gap fills. Each older page goes over the network here (on the
 * desktop it is local), so after this the newest page shows alone until the pages connect.
 */
export const GAP_SHOW_MS = 2_000

const sequenced = (messages: readonly Message[]) => messages.every(m => /^\d+$/.test(m.sequence))

/**
 * The desktop's `joinGroupHistory`: an older run joined to a newer one, without duplicates. The newer run decides: what
 * of the older run is at or below its `floor` (removed by retention) or past its head (a server restored from a backup)
 * is left out. `null` when messages between them are missing or the two disagree about a message, so a chat never
 * shows a hidden gap or another history. Every message of both stays: a chat shows as many as were read (the desktop
 * keeps its newest 240). Only those saved before messages had a time go once a page has them, and are read again.
 */
export function joinHistory(older: readonly Message[], newer: History): History | null {
  if (!sequenced(older) || !sequenced(newer.messages) || !/^\d+$/.test(newer.head)) return null
  const head = BigInt(newer.head)
  const floor = newer.floor && /^\d+$/.test(newer.floor) ? BigInt(newer.floor) : 0n
  const timed = newer.messages.some(m => m.committed !== undefined)
  const kept = older.filter(m => BigInt(m.sequence) > floor && BigInt(m.sequence) <= head && (!timed || m.committed !== undefined))
  const added = newer.messages
  const start = added[0] && BigInt(added[0].sequence)
  if (start !== undefined && kept.length) {
    if (BigInt(kept.at(-1)!.sequence) + 1n < start) return null
    if (BigInt(added.at(-1)!.sequence) + 1n < BigInt(kept[0]!.sequence)) return null
    // One message at one sequence: the same sequence with another ID, or the same ID at another sequence, is another
    // history (the desktop's helper checks only the first).
    const ids = new Map(added.map(m => [m.sequence, m.messageId]))
    const sequences = new Map(added.map(m => [m.messageId, m.sequence]))
    if (kept.some(m => (ids.has(m.sequence) && ids.get(m.sequence) !== m.messageId)
      || (sequences.has(m.messageId) && sequences.get(m.messageId) !== m.sequence))) return null
  }
  const end = added.length ? BigInt(added.at(-1)!.sequence) : undefined
  const messages = [
    ...kept.filter(m => start === undefined || BigInt(m.sequence) < start),
    ...added,
    ...kept.filter(m => end !== undefined && BigInt(m.sequence) > end),
  ]
  return { head: messages.at(-1)?.sequence ?? newer.head, ...(floor ? { floor: String(floor) } : {}), messages }
}

const canonical = (sequence: string) => /^(0|[1-9]\d*)$/.test(sequence)

/** Whether rows are messages that follow one another by sequence with no gap, each once: a page as the server gives it. */
export function isRun(messages: readonly unknown[]): messages is Message[] {
  if (!messages.every(isMessage)) return false
  return messages.every((m, i) => canonical(m.sequence) && (i === 0 || BigInt(m.sequence) === BigInt(messages[i - 1]!.sequence) + 1n))
    && new Set(messages.map(m => m.messageId)).size === messages.length
}

/** The run without what retention removed up to `floor`, when that is more than it knew of. */
export function above(history: History, floor: bigint): History {
  if (!floor || (history.floor && canonical(history.floor) && BigInt(history.floor) >= floor)) return history
  return { ...history, floor: String(floor), messages: history.messages.filter(m => !canonical(m.sequence) || BigInt(m.sequence) > floor) }
}

/** What pages from the computer say of messages it gave before. */
export interface Given {
  /** Retention removed every message up to this one. */
  floor?: bigint
  /** The newest it has. Lower than a message it gave before means a server restored from a backup. */
  head?: bigint
  /** The message at each sequence given. */
  ids: ReadonlyMap<string, string>
}

/** What one page says of them. */
export function givenBy(page: Pick<Page, 'messages'> & { head?: string; floor?: string }): Given {
  const sequence = (value?: string) => (typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : undefined)
  return { head: sequence(page.head), floor: sequence(page.floor), ids: new Map(page.messages.filter(isMessage).map(m => [m.sequence, m.messageId])) }
}

/** The messages that still stand by what was given since; undefined when none do. */
export function standing(messages: Message[], { floor = 0n, head, ids }: Given): Message[] | undefined {
  if (head === undefined && !floor && !ids.size) return messages
  const kept = messages.filter(message => {
    const at = /^\d+$/.test(message.sequence) ? BigInt(message.sequence) : undefined
    return at !== undefined && at > floor && (head === undefined || at <= head)
  })
  // Another message where one was is another history from there on, or from before: what agrees below it stands.
  const given = new Set(ids.values())
  let agreed = 0
  for (const [i, { sequence, messageId }] of kept.entries()) {
    const id = ids.get(sequence)
    if (id === messageId) agreed = i + 1
    else if (id !== undefined || given.has(messageId)) return agreed ? kept.slice(0, agreed) : undefined
  }
  return kept.length === messages.length ? messages : kept.length ? kept : undefined
}
