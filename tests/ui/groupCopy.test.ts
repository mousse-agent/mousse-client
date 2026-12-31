import { expect, it } from 'vitest'
import type { MessagesEvent, Page } from '../../src/ui/groups/contract'
import { emptyCopy, listOf, packCopy, trimmed, unpackCopy, withEvent, withPage, type GroupCopy } from '../../src/ui/groups/groupCopy'
import { idOf, World } from './groupWorld'

/**
 * What this phone holds of a channel is what its server has, whatever the order things arrive in. Inputs: new messages,
 * replies, replies that stand in the channel too, edits, removals, answers, reactions, retention; the newest page, older
 * and newer ones, one around a message, of the main list and of replies; a page that was read before changes that came
 * first; changes in parts; what this person read, here and elsewhere; a stop with what was kept, and changes missed
 * meanwhile; what is let go of. The desktop's rule has the same test.
 */
const PEOPLE = ['Jo', 'Sam', 'Lee'], ME = idOf('Jo'), WHERE = 'Atlas #general'
/** Numbers that look random and are the same in every run. */
function dice(seed: number) {
  let at = seed
  const next = () => ((at = (Math.imul(at ^ (at >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0) >>> 0) / 2 ** 32
  return { of: (count: number) => Math.floor(next() * count), one: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]! }
}
function setup(seed: number) {
  const world = new World({ now: () => 1_800_000_000_000 })
  const group = world.addGroup({ name: 'Atlas', people: PEOPLE })
  const channel = group.channels[0]!
  const place = { groupId: group.groupId, channelId: channel.channelId }
  const { of, one } = dice(seed)
  const kept = () => channel.messages.filter(m => m.sequence > channel.floor)
  const nameOf = (memberId: string) => PEOPLE.find(name => idOf(name) === memberId)!
  const act = (reads = true): unknown => {
    const all = kept(), live = all.filter(m => !m.removed), mains = all.filter(m => !m.parentId)
    if (!live.length) return world.say(one(PEOPLE), WHERE, { text: 'words ' + of(1000) })
    const target = one(live), who = nameOf(target.memberId)
    switch (of(10)) {
      case 0:
      case 1:
        return world.say(one(PEOPLE), WHERE, { text: 'words ' + of(1000) })
      case 2:
      case 3:
      case 4:
        return mains.length ? world.say(one(PEOPLE), WHERE, { text: 'reply ' + of(1000), parentId: one(mains).messageId, ...(of(3) ? {} : { alsoInChannel: true }) }) : undefined
      case 5:
        return world.by(who, WHERE, 'edit', { messageId: target.messageId, text: 'other words ' + of(1000) })
      case 6:
        return of(3) ? undefined : world.by(who, WHERE, 'remove', { messageId: target.messageId })
      case 7:
        return world.by(one(PEOPLE), WHERE, 'groups.react', { messageId: target.messageId, emoji: one(['👍', '🎉']), on: !!of(2) })
      case 8: {
        const { parentId } = target
        if (!reads || (parentId && !all.some(m => m.messageId === parentId))) return
        return world.by('Jo', WHERE, 'groups.messages.read', { sequence: String(target.sequence), ...(parentId ? { parentId } : {}) })
      }
      default: {
        if (!of(4)) return world.expire(WHERE, Math.min(channel.head, channel.floor + of(3)))
        const question = live.find(m => m.messageId === target.parentId)
        return question && world.by(nameOf(question.memberId), WHERE, 'answer', { messageId: question.messageId, reply: target.messageId })
      }
    }
  }
  return { world, channel, place, of, one, act, kept }
}

it.each(Array.from({ length: 60 }, (_, seed) => seed + 1))('holds what the server has, in run %i', seed => {
  const { world, channel, place, of, one, act, kept } = setup(seed)
  for (let i = 0; i < 90; i++) act()
  const page = (input: object): Page => structuredClone(world.page(channel, ME, { ...place, ...input }))
  /** Told, and not arrived yet. */
  let line: MessagesEvent[] = []
  const watch = (places: Record<string, string> = {}) => {
    const { ack, missed, stop } = world.watch(ME, { groupId: place.groupId, channelIds: [place.channelId], places }, event => void line.push(event))
    line = missed
    return { at: ack.channels[0]!, stop }
  }
  let { at, stop } = watch()
  let copy: GroupCopy = emptyCopy({ place: at.place })
  let named = false
  const arrive = () => {
    const event = line.shift()
    if (!event) return
    if (event.reason !== 'messages' || event.messages.length < 2 || of(2)) return void (copy = withEvent(copy, event))
    // It did not fit in one.
    copy = withEvent(copy, { ...event, messages: event.messages.slice(0, 1), more: true })
    copy = withEvent(copy, { ...event, messages: event.messages.slice(1) })
  }
  for (let step = 0; step < 120; step++) {
    const lists = ['', ...kept().filter(m => !m.parentId).map(m => m.messageId)]
    switch (of(6)) {
      case 0:
      case 1:
        act()
        break
      case 2:
      case 3:
        arrive()
        break
      case 4: {
        const parentId = of(2) ? one(lists) : ''
        const held = copy.lists.get(parentId)
        const asked: { before?: string; after?: string; around?: string } = [{}, held && { before: held.from }, held && { after: held.to }, { around: one(kept())?.messageId }][of(4)] ?? {}
        if ('around' in asked && !asked.around) break
        const newest = !parentId && !Object.keys(asked).length
        const read = page({ ...asked, ...(parentId && !('around' in asked) ? { parentId } : {}) })
        if (newest) read.repliesTo = world.repliesTo(channel, ME, Infinity)
        // It was read before what comes now. Nothing is marked as read meanwhile: a message this page brings first would
        // count what was unread then, until it changes again.
        for (let i = of(3); i > 0; i--) {
          act(false)
          while (line.length && of(3)) arrive()
        }
        const added = withPage(copy, read, asked)
        // The page this person opens the channel with names them. They are not kept over a restart.
        if (added && newest) named = true
        copy = added ?? copy
        break
      }
      default:
        if (of(5)) break
        // Closed and started again, from what is saved.
        stop()
        for (let i = of(4); i > 0; i--) act()
        copy = unpackCopy(JSON.parse(JSON.stringify(packCopy(copy))))
        named = false
        ;({ at, stop } = watch(copy.place === undefined ? {} : { [place.channelId]: copy.place }))
        if (at.floor && BigInt(at.floor) > BigInt(copy.floor ?? '0')) copy = withEvent(copy, { ...place, reason: 'reset', cause: 'floor', place: copy.place!, floor: at.floor })
    }
    if (!of(30)) copy = trimmed(copy, { messages: 10, replies: 2 })
  }
  while (line.length) arrive()
  const now = kept().map(record => world.wire(channel, record, ME))
  for (const [name, { from, to, live, older }] of copy.lists) {
    const all = now.filter(m => (name ? m.parentId === name : !m.parentId || m.alsoInChannel))
    const inside = all.filter(m => BigInt(m.sequence) >= BigInt(from) && (live || BigInt(m.sequence) <= BigInt(to)))
    expect(listOf(copy, name), `list ${name || 'main'} from ${from} to ${live ? 'now' : to}`).toEqual(inside)
    if (!older) expect(inside[0]).toEqual(all[0])
  }
  // It knows of every new reply, also to messages it does not have.
  const waiting = now.filter(m => m.replies?.unread).map(m => m.messageId)
  if (named) expect(copy.repliesTo.filter(id => now.some(m => m.messageId === id)).sort()).toEqual(waiting.sort())
  // Every other message it still has is as it is now, too.
  for (const message of copy.messages.values()) expect(message).toEqual(now.find(m => m.messageId === message.messageId))
})
