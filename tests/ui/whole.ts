import { cachedCopy, type CachedGroups } from '../../src/connection/groupsCache'
import type { ChannelMessage, Changed, Message, MessagesEvent, Page } from '../../src/ui/groups/contract'
import { emptyCopy, listOf, withPage } from '../../src/ui/groups/groupCopy'

// Messages and pages as the Group's client gives them, for a test that writes down only what it is about: each message
// stands as it was sent, and whatever is before a page's first message is older.
export const whole = (message: Message & Partial<ChannelMessage>) => ({ clock: message.sequence, version: '0', ...message }) as ChannelMessage

type Part = Pick<Page, 'groupId' | 'channelId'> & Partial<Omit<Page, 'messages'>> & { messages: readonly (Message & Partial<ChannelMessage>)[] }
export function wholePage({ messages, ...page }: Part): Page {
  const first = messages[0]?.sequence, last = messages.at(-1)?.sequence, floor = BigInt(page.floor ?? '0')
  const head = page.head ?? last ?? String(floor), older = first !== undefined && BigInt(first) > floor + 1n
  return {
    clock: messages.reduce((clock, { clock: at = '0' }) => (BigInt(at) > BigInt(clock) ? at : clock), head), head,
    from: older ? first : String(floor + 1n), to: last ?? head, ...(older ? { older } : {}), ...page, messages: messages.map(whole),
  }
}

/** Live: these messages of a channel are new, or changed. */
export const cameLive = (place: { groupId: string; channelId: string }, ...messages: (Message & Partial<ChannelMessage>)[]): MessagesEvent => {
  const clock = messages.map(whole).reduce((most, { clock }) => (BigInt(clock) > BigInt(most) ? clock : most), '0')
  return { ...place, reason: 'messages', place: `live.${clock}`, clock, messages: messages.map(whole) }
}

let begun = 0
/** The live updates of a channel begin anew, somewhere they were not before: what came meanwhile is only on its next page. */
export const cutOff = (groupId = 'atlas', channelId = 'd'): Changed =>
  ({ groupId, reason: 'coverage', channels: [{ channelId, place: `anew.${++begun}`, head: '0', reset: true }] })

/** What the phone holds once it read these messages. */
export const copyOf = (messages: Part['messages'], page: Partial<Omit<Page, 'messages'>> = {}) => withPage(emptyCopy(), wholePage({ groupId: '', channelId: '', ...page, messages }))!
/** The messages saved of a channel. */
export function savedMessages(entry: CachedGroups | undefined) {
  const copy = cachedCopy(entry)
  return copy && listOf(copy)
}
