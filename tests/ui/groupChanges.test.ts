// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { manualNetworkSignals } from '../../src/connection/networkSignals'
import type { ChannelMessage, Request } from '../../src/ui/groups/contract'
import { createGroupChanges, type ChangeRequest, type GroupChange } from '../../src/ui/groups/groupChanges'
import { idOf, World } from './groupWorld'

/**
 * Edits, removals and chosen answers on their way to a made-up server that follows its rules: one receipt for each ID,
 * and nothing over words or an answer the person had not seen. Inputs: what is asked while something of the same message
 * waits, what the server or the network says to each try, another device that is faster, the app closed in between, and
 * files that are still read as a message is removed.
 */
const WHERE = 'Atlas #design', ME = idOf('Jo')
type Trouble = string | 'unanswered' | undefined
let ids = 0
function phone(world = new World()) {
  if (!world.groups.length) world.addGroup({ name: 'Atlas', people: ['Jo', 'Sam'], bots: [{ name: 'Scout' }], channels: ['design'] })
  const group = world.groups[0]!, channel = group.channels[0]!, place = { groupId: group.groupId, channelId: channel.channelId }, slot = `${place.groupId}/${place.channelId}`
  const from = { memberId: ME, group: 'Atlas', channel: 'design' }, signals = manualNetworkSignals()
  /** What each try was, and what is wrong with the network at the next ones. */
  const tries: ChangeRequest['input'][] = [], troubles: Trouble[] = [], told: string[] = [], kept = new Map<string, GroupChange>(), had = new Map<string, ChannelMessage>()
  let always: Trouble
  const request = (async (op: string, input: ChangeRequest['input']) => {
    tries.push(structuredClone(input))
    const trouble = troubles.length ? troubles.shift() : always
    if (trouble && trouble !== 'unanswered') throw { code: trouble }
    const said = structuredClone(world.ask(ME, op, input as never))
    // It arrived, and its answer is lost.
    if (trouble) throw { code: 'timeout' }
    return said
  }) as unknown as Request
  const queue = createGroupChanges({
    signals, changed: () => {}, doubted: () => { told.push('doubted') },
    answered: (_slot, _request, message) => { had.set(message.messageId, message) },
    refused: (_slot, _request, one) => { told.push(`${one.kind} ${one.why}`) },
    save: one => { kept.set(one.input.opId, structuredClone(one)) }, drop: id => { kept.delete(id) },
  })
  const record = (messageId: string) => channel.messages.find(message => message.messageId === messageId)!
  const change = (messageId: string) => ({ ...place, messageId, opId: `${++ids}`.padStart(32, '0'), createdAt: 1 })
  const about = { from, box: slot }
  return {
    world, queue, tries, troubles, told, kept, had, signals, slot, request, record,
    /** From now on each try ends so, until something else is said. */
    network(now: Trouble) { always = now },
    link: () => queue.link(slot, request),
    edit(messageId: string, text: string, seen = record(messageId).version) { queue.make({ kind: 'edit', input: { ...change(messageId), seen, text, mentions: [] } }, about) },
    remove(messageId: string, files?: Promise<unknown>) { queue.make({ kind: 'remove', input: change(messageId) }, about, files) },
    choose(messageId: string, reply: string | null, seen = record(messageId).answer?.version ?? '0') { queue.make({ kind: 'answer', input: { ...change(messageId), seen, answer: reply === null ? null : { messageId: reply, version: record(reply).version } } }, about) },
    waiting: () => queue.list(slot).map(one => `${one.kind}${one.kind === 'edit' ? ` ${one.input.text}` : ''} ${one.why ?? one.state}`),
    words: (messageId: string) => (record(messageId).removed ? undefined : record(messageId).text),
  }
}
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const MINUTES = 60_000

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function chat() {
  const one = phone()
  one.world.say('Jo', WHERE, { messageId: 'mine', text: 'First' })
  one.world.say('Sam', WHERE, { messageId: 'r1', text: 'Blue', parentId: 'mine' })
  one.world.say('Sam', WHERE, { messageId: 'r2', text: 'Red', parentId: 'mine' })
  one.link()
  return one
}

it('sends a change, says what its server has then, and keeps nothing', async () => {
  const one = chat()
  one.edit('mine', 'Second')
  expect([one.waiting(), one.kept.size]).toEqual([['edit Second waiting'], 1])
  await pass()
  expect([one.words('mine'), one.had.get('mine')!.text, one.waiting(), one.kept.size, one.told]).toEqual(['Second', 'Second', [], 0, []])
})

it('an edit made while another is on its way goes after it, as one of its words', async () => {
  const one = chat(), { version } = one.record('mine')
  one.troubles.push('unanswered')
  one.edit('mine', 'Second', version)
  // The person still has the words of the one on its way in front of them.
  one.edit('mine', 'Third', version)
  one.edit('mine', 'Fourth', version)
  await pass()
  // The third was never tried, so the fourth took its place.
  expect(one.waiting()).toEqual(['edit Second waiting', 'edit Fourth waiting'])
  await pass(MINUTES)
  expect([one.words('mine'), one.waiting(), one.told]).toEqual(['Fourth', [], []])
  expect(one.tries.map(input => (input as { text: string }).text)).toEqual(['Second', 'Second', 'Fourth'])
  expect(one.tries[0]).toEqual(one.tries[1])
})

it('so does a choice of an answer made while another is on its way', async () => {
  const one = chat()
  one.troubles.push('unanswered')
  one.choose('mine', 'r1')
  one.choose('mine', 'r2', '0')
  await pass(MINUTES)
  expect([one.record('mine').answer?.replyId, one.waiting(), one.told]).toEqual(['r2', [], []])
  one.choose('mine', null)
  await pass()
  expect(one.record('mine').answer?.replyId).toBeUndefined()
})

it.each(['offline', 'timeout', 'server_update_required', 'update_required', 'unavailable'])('waits as long as it takes while the answer is %s, and is done once', async code => {
  const one = chat()
  one.network(code)
  one.edit('mine', 'Second')
  one.remove('r1')
  await pass(3 * 24 * 60 * MINUTES)
  // Not more often than each five minutes once a while has passed.
  expect(one.tries.length).toBeLessThan(2 * (3 * 24 * 12 + 10))
  expect([one.waiting(), one.told]).toEqual([['edit Second waiting', 'remove waiting'], []])
  one.network(undefined)
  // The app is back on screen, or the network is.
  one.signals.fire(true)
  await pass()
  // Only its writer or an admin removes: Jo made the Group.
  expect([one.words('mine'), one.words('r1'), one.waiting()]).toEqual(['Second', undefined, []])
})

it('a removal takes the place of edits that did not go out, and of what they were waiting for', async () => {
  const one = chat()
  one.network('offline')
  one.edit('mine', 'Second')
  await pass()
  one.remove('mine')
  expect(one.waiting()).toEqual(['remove waiting'])
  one.network(undefined)
  await pass(MINUTES)
  expect([one.words('mine'), one.tries.filter(input => 'text' in input).length]).toEqual([undefined, 1])
})

it('an edit another device was faster than changes nothing, and stays with the words that stand', async () => {
  const one = chat(), { version } = one.record('mine')
  one.world.by('Jo', WHERE, 'edit', { messageId: 'mine', text: 'From the computer' })
  one.edit('mine', 'From the phone', version)
  await pass(MINUTES)
  expect([one.words('mine'), one.waiting(), one.told]).toEqual(['From the computer', ['edit From the phone changed'], ['edit changed']])
  expect(one.queue.list(one.slot)[0]!.message).toMatchObject({ text: 'From the computer', version: one.record('mine').version })
  // Saved again over those, in the knowledge of them, it takes the place of the one that came back.
  one.edit('mine', 'From the phone')
  await pass()
  expect([one.words('mine'), one.waiting(), one.kept.size]).toEqual(['From the phone', [], 0])
})

it('an edit over one that waits goes over no words that came behind that', async () => {
  const one = chat(), { version } = one.record('mine')
  one.queue.unlink(one.slot)
  one.edit('mine', 'Second', version)
  one.world.by('Jo', WHERE, 'edit', { messageId: 'mine', text: 'From the computer' })
  // The channel has the newer words, and shows the ones that wait.
  one.edit('mine', 'Third')
  one.link()
  await pass(MINUTES)
  expect([one.words('mine'), one.waiting()]).toEqual(['From the computer', ['edit Third changed']])
})

it('nothing is lost where the other device wrote the same', async () => {
  const one = chat(), { version } = one.record('mine')
  one.world.by('Jo', WHERE, 'edit', { messageId: 'mine', text: 'Same' })
  one.edit('mine', 'Same', version)
  await pass()
  expect([one.waiting(), one.told]).toEqual([[], []])
})

it('the last of two edits is the one that comes back', async () => {
  const one = chat(), { version } = one.record('mine')
  one.troubles.push('timeout')
  one.edit('mine', 'Second', version)
  await pass()
  one.edit('mine', 'Third', version)
  one.world.by('Jo', WHERE, 'edit', { messageId: 'mine', text: 'From the computer' })
  await pass(MINUTES)
  expect([one.words('mine'), one.waiting(), one.told]).toEqual(['From the computer', ['edit Third changed'], ['edit changed']])
})

it('an edit of a message that is gone stays for its words, a removal is what was wanted', async () => {
  const one = chat(), { version } = one.record('mine')
  one.world.by('Jo', WHERE, 'remove', { messageId: 'mine' })
  one.edit('mine', 'Second', version)
  await pass()
  expect(one.waiting()).toEqual(['edit Second removed'])
  one.queue.discard(one.slot, one.tries[0]!.opId)
  one.remove('mine')
  await pass()
  expect([one.waiting(), one.told]).toEqual([[], ['edit removed']])
})

it('what the server refuses is said, and only the words of an edit are kept', async () => {
  const one = chat()
  one.network('access_denied')
  one.edit('mine', 'Second')
  one.remove('r1')
  one.choose('mine', 'r2')
  await pass()
  expect(one.waiting()).toEqual(['edit Second access_denied'])
  expect(one.told.sort()).toEqual(['answer access_denied', 'doubted', 'doubted', 'doubted', 'edit access_denied', 'remove access_denied'])
})

it('a choice of a reply that was edited meanwhile is not made', async () => {
  const one = chat(), input = { version: one.record('r1').version }
  one.queue.unlink(one.slot)
  one.choose('mine', 'r1')
  one.world.by('Sam', WHERE, 'edit', { messageId: 'r1', text: 'Green', seen: input.version })
  one.link()
  await pass(1000)
  expect([one.record('mine').answer, one.waiting(), one.told]).toEqual([undefined, [], ['answer changed']])
})

it('goes on after the app was closed, with the very same request', async () => {
  const before = chat()
  before.network('unanswered')
  before.edit('mine', 'Second')
  before.remove('r1')
  await pass()
  const kept = structuredClone([...before.kept.values()]), after = phone(before.world)
  after.queue.restore(kept)
  await pass(MINUTES)
  // Nobody said yet that the channel may be asked.
  expect([after.waiting(), after.tries]).toEqual([['edit Second waiting', 'remove waiting'], []])
  after.link()
  await pass()
  expect([after.words('mine'), after.words('r1'), after.waiting(), after.told]).toEqual(['Second', undefined, [], []])
  expect(after.tries).toEqual(before.tries.slice(0, 2))
})

it('a removal waits for the files it takes away to be read, but not for ever', async () => {
  const one = chat()
  let read!: () => void
  one.remove('mine', new Promise<void>(resolve => { read = resolve }))
  one.remove('r1', new Promise(() => {}))
  await pass(1000)
  // The network coming back does not hurry it.
  one.signals.fire(true)
  await pass(1000)
  expect(one.tries).toEqual([])
  read()
  await pass()
  expect([one.words('mine'), one.words('r1')]).toEqual([undefined, 'Blue'])
  await pass(10_000)
  expect(one.words('r1')).toBeUndefined()
})

it('a lost channel takes nothing more, and the words of an edit stay', async () => {
  const one = chat()
  one.network('offline')
  one.edit('mine', 'Second')
  one.remove('r1')
  await pass()
  one.queue.lose(one.slot)
  one.network(undefined)
  await pass(60 * MINUTES)
  expect([one.words('mine'), one.words('r1'), one.waiting()]).toEqual(['First', 'Blue', ['edit Second access_denied']])
  one.queue.signOut()
  expect(one.waiting()).toEqual([])
})

// Any order of all of it on two devices, over a network that loses requests and answers, with the app closed at times. At
// the end nothing waits, each request was repeated unchanged, and each edit is what stood after the one before it, came
// back to its writer, or gave way to something they did later.
it.each(Array.from({ length: 60 }, (_, seed) => seed + 1))('any order of it ends well: %i', async seed => {
  let state = seed * 2654435761 % 4294967296
  const random = (n: number) => { state = (state * 1664525 + 1013904223) % 4294967296; return Math.floor(state / 4294967296 * n) }
  const troubles: Trouble[] = [undefined, undefined, undefined, 'offline', 'unanswered', 'unanswered', 'rate_limited']
  let one = chat()
  const all: ChangeRequest['input'][][] = [one.tries], refused: string[] = []
  /** What was in front of the person at each edit here: the words of the last one, or the server's. */
  const shown = () => { const last = one.queue.list(one.slot).filter(it => it.kind === 'edit' && it.state === 'waiting').at(-1); return last?.kind === 'edit' ? last.input.text : one.words('mine') }
  const history: string[] = ['First']
  one.world.watch(ME, { groupId: one.slot.split('/')[0]!, channelIds: [one.slot.split('/')[1]!], places: {} }, () => { const now = one.words('mine'); if (now !== undefined && history.at(-1) !== now) history.push(now) })
  const edits: { text: string; on: string }[] = []
  for (let step = 0; step < 14; step++) {
    const what = random(12), text = `v${step}`
    if (what < 5 && one.words('mine') !== undefined && !one.queue.list(one.slot).some(it => it.kind === 'remove' && it.input.messageId === 'mine')) {
      edits.push({ text, on: shown()! })
      one.edit('mine', text)
    } else if (what === 5 && one.words('mine') !== undefined) one.world.by('Jo', WHERE, 'edit', { messageId: 'mine', text: `other ${step}` })
    else if (what === 6) one.choose('mine', random(2) ? 'r1' : null)
    else if (what === 7) one.world.by('Sam', WHERE, 'edit', { messageId: 'r1', text })
    else if (what === 8 && step > 9) one.remove('mine')
    else if (what === 9) {
      const kept = structuredClone([...one.kept.values()]), before = one
      before.queue.signOut()
      one = phone(before.world)
      all.push(one.tries)
      one.queue.restore(kept.sort((a, b) => a.order - b.order))
      one.link()
    } else one.network(troubles[random(troubles.length)])
    await pass(random(4) ? random(3000) : 0)
    // The person looks at what came back, and lets go of it.
    for (const it of one.queue.list(one.slot)) if (it.state === 'refused') { refused.push((it.input as { text: string }).text); one.queue.discard(one.slot, it.input.opId) }
  }
  one.network(undefined)
  await pass(30 * MINUTES)
  for (const it of one.queue.list(one.slot)) if (it.state === 'refused') refused.push((it.input as { text: string }).text)
  expect(one.waiting().filter(it => it.endsWith('waiting'))).toEqual([])
  const sent = new Map<string, string>()
  for (const input of all.flat()) {
    const same = JSON.stringify(input)
    expect(sent.get(input.opId) ?? same).toBe(same)
    sent.set(input.opId, same)
  }
  edits.forEach(({ text, on }, index) => {
    const at = history.indexOf(text)
    // Over nothing but what was in front of its writer.
    if (at > 0) expect([on, ...edits.slice(0, index).map(it => it.text)]).toContain(history[at - 1])
    else if (!refused.includes(text)) expect(index < edits.length - 1 || one.words('mine') === undefined, `${text} is nowhere`).toBe(true)
  })
})
