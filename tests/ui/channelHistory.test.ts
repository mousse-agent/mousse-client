import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindGroupsScope, cachedCopy, chatKey, groupsCache } from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { createChannelHistory, listState } from '../../src/ui/groups/channelHistory'
import type { ChannelMessage, MessagesEvent, Request } from '../../src/ui/groups/contract'
import { listOf, MAIN_LIST } from '../../src/ui/groups/groupCopy'
import { idOf, World } from './groupWorld'

/**
 * The messages of an open channel, against a made-up server whose answers and live words come when the test says so.
 * Inputs: an app that opens the channel for the first time, again, and after a restart with what it saved; messages,
 * edits and reads that come live, before, during and after a page; live updates that begin anew somewhere else or after a
 * backup; retention; a reader further up; older pages; sends without an answer; refusals, silence and broken pages; a
 * chat that closes, and an app out of sight.
 */
const ME = idOf('Jo'), WHERE = 'Atlas #general'
const page = { visibilityState: 'visible' }
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('document', page); page.visibilityState = 'visible' })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const settle = () => vi.advanceTimersByTimeAsync(0)

type Asked = { op: string; input: Record<string, unknown>; answer(change?: (told: any) => unknown): Promise<void>; refuse(code: string): Promise<void> }
function setup({ messages = 3, most = 40 } = {}) {
  const world = new World({ page: most, now: () => 1_800_000_000_000 })
  const group = world.addGroup({ name: 'Atlas', people: ['Jo', 'Sam', 'Lee'] }), channel = group.channels[0]!
  const place = { groupId: group.groupId, channelId: channel.channelId }
  const say = (...texts: string[]) => texts.map(text => world.say('Sam', WHERE, { text }))
  say(...Array.from({ length: messages }, (_, i) => `m${i + 1}`))
  const disk = memoryThreadCacheBackend()

  /** An app on this phone. `held`: calls that the test answers itself. */
  function phone(held: string[] = []) {
    const asked: Asked[] = [], calls: string[] = []
    const request = vi.fn((op: string, input: Record<string, unknown>) => {
      calls.push(op)
      if (!held.includes(op)) return Promise.resolve().then(() => structuredClone(world.ask(ME, op, input)))
      return new Promise((resolve, reject) => {
        // It says what stood when it was asked.
        let said: unknown, code: unknown
        try { said = structuredClone(world.ask(ME, op, input)) } catch (reason) { code = reason }
        asked.push({
          op, input,
          answer: async (change = value => value) => { code ? reject(code) : resolve(change(said)); await settle() },
          refuse: async code => { reject({ code }); await settle() },
        })
      })
    }) as unknown as Request
    const cache = groupsCache(disk), scope = cache.scope('acct', 'node'), key = chatKey(place.groupId, place.channelId)
    bindGroupsScope(request, scope)
    const at = { unsure: [] as string[], reading: [] as string[], written: new Set<string>(), arrived: [] as [string, string][], refused: 0 }
    let reads = 0, allowed = 0, list = request
    const store = createChannelHistory({
      ...place, me: () => ME, request: () => list,
      unsure: () => at.unsure, written: id => at.written.has(id),
      arrived(id, message) { at.arrived.push([id, message.messageId]); at.written.add(message.messageId); at.unsure = at.unsure.filter(one => one !== id) },
      lost: () => at.refused > 0,
      begins: () => ++reads,
      answered(read) { allowed = read; at.refused = 0; return true },
      refused(read) {
        if (read < allowed) return false
        at.refused = read
        scope.remove(key)
        store.lose()
        return true
      },
    })
    store.show(MAIN_LIST, { reading: () => at.reading, hold() {}, onTop: () => true })
    let stop: (() => void) | undefined, last: string | undefined
    // What the live watch says comes in its order, some time later.
    const line: (() => void)[] = []
    let told = true
    const say = () => { if (told) for (const word of line.splice(0)) word() }
    const deliver = (event: MessagesEvent) => { last = event.place; line.push(() => store.heard(event)); say() }
    return {
      ...at, at, store, asked, calls, scope, request,
      /** The live watch begins, from what it told last, or from where the store says it goes on. */
      async watch(from = last ?? store.place()) {
        stop?.()
        const watch = world.watch(ME, { groupId: place.groupId, channelIds: [place.channelId], places: from ? { [place.channelId]: from } : {} }, deliver)
        stop = watch.stop
        const at = watch.ack.channels[0]!
        last = at.place
        line.push(() => store.covered(at))
        watch.missed.forEach(deliver)
        say()
        await settle()
      },
      /** What is told waits on the way until `true`. */
      async tells(now: boolean) { told = now; say(); await settle() },
      cut() { stop?.(); stop = undefined },
      async open() { store.start(() => {}); await settle() },
      /** The list of Groups was read anew. */
      async relist() { list = ((op, input) => request(op, input)) as Request; bindGroupsScope(list, scope); store.refresh(); await settle() },
      texts: () => { const { copy } = store.state(); return copy && listOf(copy).map(m => m.text) },
      saved: () => { const copy = cachedCopy(scope.peek(key)); return copy && listOf(copy).map(m => m.text) },
      async leave() { store.close(); stop?.(); await cache.settle() },
    }
  }
  return { world, group, channel, place, say, phone, disk }
}
const upTo = (count: number, from = 1) => Array.from({ length: count - from + 1 }, (_, i) => `m${i + from}`)

it('reads the newest messages, and from then on what comes shows without another read', async () => {
  const s = setup(), p = s.phone()
  await p.open()
  await p.watch()
  expect(p.texts()).toEqual(upTo(3))
  const before = p.calls.length
  const [m4] = s.say('m4')
  await settle()
  s.world.by('Sam', WHERE, 'edit', { messageId: m4!.messageId, text: 'm4, better' })
  s.world.by('Lee', WHERE, 'groups.react', { messageId: m4!.messageId, emoji: '👍', on: true })
  await settle()
  expect(p.texts()).toEqual([...upTo(3), 'm4, better'])
  expect(listOf(p.store.state().copy!).at(-1)!.reactions).toEqual([{ emoji: '👍', memberIds: [idOf('Lee')] }])
  // Only that it was read is said.
  expect(p.calls.slice(before)).toEqual(['groups.messages.read'])
  expect(p.saved()).toEqual(p.texts())
})

it('shows what it saved at once after a restart, and the live updates go on from there', async () => {
  const s = setup(), first = s.phone()
  await first.open()
  await first.watch()
  await first.leave()
  s.say('m4')
  const p = s.phone(['groups.open'])
  await p.open()
  expect(p.texts()).toEqual(upTo(3))
  // What was missed comes live, before the page does.
  await p.watch()
  expect(p.texts()).toEqual(upTo(4))
  s.say('m5')
  await p.asked[0]!.answer()
  expect(p.texts()).toEqual(upTo(5))
  expect(p.calls.filter(op => op === 'groups.open')).toHaveLength(1)
})

it('tells the watch from where to go on once the saved messages are known, or gone without', async () => {
  const s = setup(), first = s.phone()
  const known = vi.fn()
  first.store.start(known)
  await settle()
  expect(known).toHaveBeenCalledTimes(1)
  await first.watch()
  await first.leave()
  const p = s.phone(['groups.open'])
  const places: string[] = []
  p.store.start(() => places.push(p.store.place()))
  await settle()
  expect(places).toEqual([s.world.place(s.channel, ME)])
})

it('misses nothing that happens between its first page and its live updates', async () => {
  const s = setup(), p = s.phone()
  await p.open()
  s.say('m4')
  await p.watch()
  expect(p.texts()).toEqual(upTo(4))
  // Also when the updates began while that page was on its way, and told of a message it lacks.
  const other = setup(), q = other.phone(['groups.open'])
  await q.open()
  other.say('m4')
  await q.watch()
  other.say('m5')
  await q.asked[0]!.answer()
  await q.asked[1]!.answer()
  expect(q.texts()).toEqual(upTo(5))
  expect(q.asked).toHaveLength(2)
})

it('reads the newest page once more where the live updates begin somewhere else, and shows what was told meanwhile', async () => {
  const s = setup(), p = s.phone()
  await p.open()
  await p.watch()
  p.cut()
  s.say('m4')
  const q = p.calls.length
  // No place: from now on only.
  await p.watch('')
  s.say('m5')
  await settle()
  expect(p.texts()).toEqual(upTo(5))
  expect(p.calls.slice(q).filter(op => op !== 'groups.messages.read')).toEqual(['groups.open'])
})

it('begins anew with a server that went back to an earlier state', async () => {
  const s = setup(), p = s.phone()
  await p.open()
  await p.watch()
  p.cut()
  s.world.era = 'other'
  s.channel.messages.pop()
  s.channel.head = 2
  await p.watch()
  expect(p.texts()).toEqual(upTo(2))
  expect(p.saved()).toEqual(upTo(2))
})

it('shows a page of an earlier state while nothing is told live', async () => {
  const s = setup(), p = s.phone()
  await p.open()
  s.channel.messages.pop()
  s.channel.head = 2
  await p.store.open()
  expect(p.texts()).toEqual(upTo(2))
})

it('keeps what somebody reads further up, and all from there on, when it starts over', async () => {
  const s = setup({ messages: 60, most: 10 }), p = s.phone()
  await p.open()
  await p.watch()
  await p.store.earlier()
  await p.store.earlier()
  expect(p.texts()).toEqual(upTo(60, 31))
  p.at.reading.push(s.channel.messages[34]!.messageId)
  p.cut()
  s.say(...upTo(75, 61))
  await p.watch('')
  // From some before the message they look at.
  expect(p.texts()).toEqual(upTo(75, 16))
  // Nobody reads up there any more: the newest page alone.
  p.at.reading.length = 0
  p.cut()
  s.say(...upTo(95, 76))
  await p.watch('')
  expect(p.texts()).toEqual(upTo(95, 86))
})

it('reads a page again that is older than changes no longer at hand', async () => {
  const s = setup({ messages: 60, most: 10 }), p = s.phone(['groups.history'])
  await p.open()
  await p.watch()
  void p.store.earlier()
  await settle()
  // More changes of messages it does not hold than it keeps for a page on its way.
  for (let i = 0; i < 70; i++) s.world.by('Sam', WHERE, 'edit', { messageId: s.channel.messages[i % 45]!.messageId, text: `m${(i % 45) + 1}, ${i}` })
  await p.asked[0]!.answer()
  expect(p.asked).toHaveLength(2)
  await p.asked[1]!.answer()
  expect(p.texts()).toEqual(s.channel.messages.slice(40).map(m => m.text))
})

it('reads older messages a page at a time, down to the first', async () => {
  const s = setup({ messages: 25, most: 10 }), p = s.phone()
  await p.open()
  await p.watch()
  await Promise.all([p.store.earlier(), p.store.earlier()])
  expect(p.texts()).toEqual(upTo(25, 6))
  await p.store.earlier()
  expect(p.texts()).toEqual(upTo(25))
  const before = p.calls.length
  await p.store.earlier()
  expect(p.calls).toHaveLength(before)
  // However far they went back, only the newest are saved.
  expect(p.saved()!.at(-1)).toBe('m25')
})

it('says so when older messages could not be read, but not to nobody, and asks no more once refused', async () => {
  const s = setup({ messages: 25, most: 10 }), p = s.phone(['groups.history'])
  await p.open()
  await p.watch()
  void p.store.earlier()
  await settle()
  expect(listState(p.store.state()).earlier).toBe('loading')
  await p.asked[0]!.refuse('timeout')
  expect(listState(p.store.state()).earlier).toBe('failed')
  void p.store.earlier()
  await settle()
  page.visibilityState = 'hidden'
  await p.asked[1]!.refuse('timeout')
  expect(listState(p.store.state()).earlier).toBe('idle')
  page.visibilityState = 'visible'
  // A refusal decides nothing by itself: the newest page is read, and says the channel is still open.
  void p.store.earlier()
  await settle()
  const opens = p.calls.filter(op => op === 'groups.open').length
  await p.asked[2]!.refuse('access_denied')
  expect(p.calls.filter(op => op === 'groups.open')).toHaveLength(opens + 1)
  expect(p.texts()).toEqual(upTo(25, 16))
})

it('takes everything away when the channel is refused, and nothing on its way brings it back', async () => {
  const s = setup(), p = s.phone(['groups.open'])
  await p.open()
  await p.asked[0]!.answer()
  await p.watch()
  expect(p.saved()).toEqual(upTo(3))
  void p.store.open()
  await settle()
  await p.asked.at(-1)!.refuse('access_denied')
  expect(p.texts()).toBeUndefined()
  expect(p.saved()).toBeUndefined()
  s.say('m4')
  await settle()
  expect(p.texts()).toBeUndefined()
  // Until it is allowed again.
  void p.store.open()
  await settle()
  await p.asked.at(-1)!.answer()
  expect(p.texts()).toEqual(upTo(4))
  s.say('m5')
  await settle()
  expect(p.texts()).toEqual(upTo(5))
})

it('shows nothing of a page asked for before the channel was lost elsewhere', async () => {
  const s = setup(), p = s.phone(['groups.open'])
  await p.open()
  p.store.lose()
  await p.asked[0]!.answer()
  expect(p.texts()).toBeUndefined()
  expect(p.saved()).toBeUndefined()
})

it('keeps what shows when the newest messages could not be read, and says why until they can', async () => {
  const s = setup(), first = s.phone()
  await first.open()
  await first.leave()
  const p = s.phone(['groups.open'])
  await p.open()
  await p.asked[0]!.refuse('offline')
  expect([p.texts(), listState(p.store.state()).failed]).toEqual([upTo(3), 'offline'])
  p.store.refresh()
  await settle()
  await p.asked[1]!.answer()
  expect(listState(p.store.state()).failed).toBeUndefined()
})

it('says that an update is missing until the channel is read, however often it is asked', async () => {
  const s = setup(), p = s.phone(['groups.open']), said: unknown[] = []
  p.store.subscribe(() => said.push(listState(p.store.state()).failed))
  await p.open()
  await p.asked[0]!.refuse('server_update_required')
  said.length = 0
  void p.store.open()
  await settle()
  await p.asked[1]!.refuse('server_update_required')
  void p.store.open()
  await settle()
  expect(new Set(said)).toEqual(new Set(['server_update_required']))
  await p.asked[2]!.answer()
  expect([listState(p.store.state()).failed, p.texts()]).toEqual([undefined, upTo(3)])
})

it('reads a channel once more after a new list only if the read on its way was not enough', async () => {
  const s = setup(), first = s.phone()
  await first.open()
  await first.watch()
  await first.leave()
  s.say('m4')
  // The list comes while the page is read, and the live updates go on before it answers.
  const p = s.phone(['groups.open'])
  await p.open()
  await p.relist()
  await p.watch()
  await p.asked[0]!.answer()
  expect([p.texts(), p.asked.length]).toEqual([upTo(4), 1])
  // Nothing keeps it up to date, or the read failed: the new list may be allowed what the old one was not.
  for (const refused of [false, true]) {
    const other = s.phone(['groups.open'])
    await other.open()
    await other.relist()
    await other.relist()
    await (refused ? other.asked[0]!.refuse('stale_revision') : other.asked[0]!.answer())
    expect(other.asked).toHaveLength(2)
    await other.asked[1]!.answer()
    expect([other.texts(), listState(other.store.state()).failed, other.asked.length]).toEqual([upTo(4), undefined, 2])
  }
})

it('gives a read up that never answers, and shows nothing of it later', async () => {
  const s = setup(), p = s.phone(['groups.open'])
  await p.open()
  await vi.advanceTimersByTimeAsync(35_000)
  expect(listState(p.store.state()).failed).toBe('timeout')
  void p.store.open()
  await settle()
  await p.asked[0]!.answer(told => ({ ...told, messages: [] }))
  expect(p.texts()).toBeUndefined()
  await p.asked[1]!.answer()
  expect(p.texts()).toEqual(upTo(3))
})

it.each<[string, (told: { messages: ChannelMessage[] }) => unknown]>([
  ['a row without words', told => ({ ...told, messages: told.messages.map(({ text: _, ...m }) => m) })],
  ['a number of the wrong kind', told => ({ ...told, messages: told.messages.map(m => ({ ...m, sequence: Number(m.sequence) })) })],
  ['a row that is nothing', told => ({ ...told, messages: [null] })],
  ['no rows', ({ messages: _, ...told }) => told],
  ['another channel', told => ({ ...told, channelId: 'other' })],
])('takes a page with %s for one that could not be read', async (_what, broken) => {
  const s = setup(), p = s.phone(['groups.open'])
  await p.open()
  await p.asked[0]!.answer(broken)
  expect([p.texts(), p.saved(), listState(p.store.state()).failed, p.store.state().answers]).toEqual([undefined, undefined, 'unreadable', 0])
})

it('takes away what is no longer kept, for good', async () => {
  const s = setup({ messages: 5 }), p = s.phone()
  await p.open()
  await p.watch()
  s.world.expire(WHERE, 2)
  await settle()
  expect(p.texts()).toEqual(upTo(5, 3))
  expect(p.saved()).toEqual(upTo(5, 3))
  p.cut()
  s.world.expire(WHERE, 3)
  await p.watch()
  expect(p.texts()).toEqual(upTo(5, 4))
  // A server that has them back from a backup does not bring them back.
  s.world.era = 'other'
  s.channel.floor = 0
  await p.watch()
  expect(p.texts()).toEqual(upTo(5, 4))
})

it('marks what came as read once somebody can see it', async () => {
  const s = setup(), p = s.phone()
  await p.open()
  await p.watch()
  const marked = () => (p.request as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([op]) => op === 'groups.messages.read').map(([, input]) => input.sequence)
  page.visibilityState = 'hidden'
  s.say('m4')
  await settle()
  expect(marked()).toEqual([])
  page.visibilityState = 'visible'
  void p.store.seen()
  await settle()
  expect(marked()).toEqual(['4'])
  // My own need no mark.
  s.world.say('Jo', WHERE, { text: 'm5' })
  await settle()
  expect(marked()).toEqual(['4'])
  expect(p.store.state().copy!.lists.get('')!.maxRead).toBe('4')
})

it('reads a message whole that did not fit', async () => {
  const s = setup(), p = s.phone()
  await p.open()
  await p.watch()
  await p.tells(false)
  s.say('m4 with many words')
  const event = { ...s.world.watch(ME, { groupId: s.place.groupId, channelIds: [s.place.channelId], places: { [s.place.channelId]: p.store.place() } }, () => {}).missed[0]! } as Extract<MessagesEvent, { reason: 'messages' }>
  p.store.heard({ ...event, messages: event.messages.map(m => ({ ...m, text: 'm4 with', partial: ['text'] })) })
  expect(p.texts()!.at(-1)).toBe('m4 with')
  await settle()
  expect(p.texts()!.at(-1)).toBe('m4 with many words')
  expect(listOf(p.store.state().copy!).at(-1)!.partial).toBeUndefined()
})

it('never shows a message of mine beside itself while its send has no answer', async () => {
  const s = setup(), p = s.phone()
  await p.open()
  await p.watch()
  const id = 'a'.repeat(32)
  p.at.unsure = [id]
  const { messageId } = s.world.ask(ME, 'groups.send', { ...s.place, clientMessageId: id, text: 'mine', mentions: [] }) as { messageId: string }
  s.say('m5')
  await settle()
  expect(p.texts()).toEqual(upTo(3))
  // The answer of the send came.
  p.at.unsure = []
  p.at.written.add(messageId)
  p.store.settled()
  expect(p.texts()).toEqual([...upTo(3), 'mine', 'm5'])
  // One whose answer never comes is looked for on a page.
  const other = 'b'.repeat(32)
  p.at.unsure = [other]
  s.world.ask(ME, 'groups.send', { ...s.place, clientMessageId: other, text: 'mine too', mentions: [] })
  await settle()
  expect(p.at.arrived).toEqual([])
  await vi.advanceTimersByTimeAsync(1_500)
  expect(p.at.arrived).toEqual([[other, s.channel.messages.at(-1)!.messageId]])
  expect(p.texts()!.at(-1)).toBe('mine too')
})

it('looks again for a send that began while its page was on the way', async () => {
  const s = setup(), p = s.phone(['groups.open'])
  await p.open()
  const id = 'c'.repeat(32)
  s.world.ask(ME, 'groups.send', { ...s.place, clientMessageId: id, text: 'mine', mentions: [] })
  void p.store.open()
  await settle()
  await p.asked[0]!.answer()
  p.at.unsure = [id]
  await p.asked[1]!.answer()
  expect(p.at.arrived.map(([one]) => one)).toEqual([id])
  expect(p.texts()).toEqual([...upTo(3), 'mine'])
})

it('shows and saves nothing any more once the chat closed', async () => {
  const s = setup(), p = s.phone(['groups.open'])
  await p.open()
  p.store.close()
  await p.asked[0]!.answer()
  expect([p.texts(), p.saved()]).toEqual([undefined, undefined])
  expect(listState(p.store.state()).failed).toBeUndefined()
})

it('leaves saved messages that come after the first page', async () => {
  const s = setup(), first = s.phone()
  await first.open()
  await first.leave()
  s.say('m4')
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  const get = s.disk.get.bind(s.disk)
  s.disk.get = async key => { const found = await get(key); await slow; return found }
  const p = s.phone()
  await p.open()
  expect(p.texts()).toEqual(upTo(4))
  release()
  await settle()
  expect(p.texts()).toEqual(upTo(4))
  expect(p.saved()).toEqual(upTo(4))
})

it('ends at what the server has, whatever comes when', async () => {
  for (let seed = 1; seed <= 60; seed++) {
    let at = seed * 7919
    const of = (count: number) => { at = Math.imul(at ^ (at >>> 13), 0x5bd1e995) + 0x3c6ef372 | 0; return (at >>> 8) % count }
    const s = setup({ messages: 30, most: 10 })
    let p = s.phone(['groups.open', 'groups.history'])
    /** The replies on screen, by the message they are to, and how each goes. */
    const replies = new Map<string, () => void>()
    await p.open()
    for (let step = 0; step < 70; step++) {
      const { messages } = s.channel, target = messages[of(messages.length)]!, parents = messages.filter(m => !m.parentId)
      switch (of(11)) {
        case 0: s.say(`m${s.channel.head + 1}`); break
        case 1: s.world.say(['Sam', 'Jo'][of(2)]!, WHERE, { text: 'reply', parentId: parents[of(5)]!.messageId, ...(of(2) ? { alsoInChannel: true } : {}) }); break
        case 2: if (target.memberId === idOf('Sam') && !target.removed) {
          if (of(3)) s.world.by('Sam', WHERE, 'edit', { messageId: target.messageId, text: `other ${step}` })
          else s.world.by('Sam', WHERE, 'remove', { messageId: target.messageId })
        } break
        case 3: await p.asked.splice(of(p.asked.length || 1), 1)[0]?.answer(); break
        case 4: void p.store.earlier(); break
        case 5: await p.tells(!!of(3)); break
        case 6: await p.watch(of(3) ? undefined : ''); break
        case 7: void p.store.open(); break
        case 8: {
          const { messageId } = parents[of(5)]!, close = replies.get(messageId)
          if (close) { close(); replies.delete(messageId) }
          else replies.set(messageId, p.store.show(messageId, { reading: () => [], hold() {}, onTop: () => true }))
          break
        }
        case 9: for (const list of replies.keys()) void p.store.earlier(list); break
        default:
          if (of(4)) break
          for (const close of replies.values()) close()
          replies.clear()
          await p.leave()
          p = s.phone(['groups.open', 'groups.history'])
          await p.open()
      }
      await settle()
    }
    await p.tells(true)
    await p.watch()
    for (let i = 0; i < 40 && p.asked.length; i++) await p.asked.shift()!.answer()
    const { copy } = p.store.state()
    for (const list of [MAIN_LIST, ...replies.keys()]) {
      const held = copy!.lists.get(list)!
      expect(held.live, `run ${seed}`).toBe(true)
      expect(listOf(copy!, list), `run ${seed}`).toEqual(s.channel.messages.filter(m => (list ? m.parentId === list : !m.parentId || m.alsoInChannel) && m.sequence >= Number(held.from)).map(m => s.world.wire(s.channel, m, ME)))
    }
  }
})
