// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { manualNetworkSignals } from '../../src/connection/networkSignals'
import { resetUploadHolds, uploadSummary } from '../../src/connection/uploadKeepAlive'
import { resetUploads } from '../../src/connection/uploadProgress'
import type { Message, Request } from '../../src/ui/groups/contract'
import { createGroupOutbox, GIVE_UP_MS, SILENT_MS, type Delivered, type Unsent } from '../../src/ui/groups/groupOutbox'
import { addFiles, dropUploads, linkOf, linkUploads, takeFiles } from '../../src/ui/groups/groupUploads'

/**
 * Messages on their way into a channel: one at a time, in the order they were written, tried again quietly while that can
 * help. Inputs: what the server says to each attempt, how long it is away, whether the app is on screen, files that go
 * up, stop or fail, and what the person does meanwhile.
 */

const SLOT = 'atlas/d', PLACE = { groupId: 'atlas', channelId: 'd' }
type Call = { method: string; input: Record<string, unknown>; resolve(value: unknown): void; reject(reason: unknown): void }
function computer() {
  const calls: Call[] = [], arrived: Delivered[] = [], said: string[] = [], kept = new Map<string, Unsent>()
  // What a call gets: an answer, a failure's code, or nothing until the test gives it.
  let answer: (method: string, input: Record<string, unknown>) => unknown = () => undefined
  let refused = false
  const request = vi.fn((method: string, input: Record<string, unknown>) => new Promise((resolve, reject) => {
    calls.push({ method, input, resolve, reject })
    const now = answer(method, input)
    if (typeof now === 'string') reject({ code: now })
    else if (now) resolve(now)
  })) as unknown as Request
  linkUploads(SLOT, request, true)
  const signals = manualNetworkSignals()
  const outbox = createGroupOutbox({
    link: linkOf, allowed: () => !refused, signals,
    changed: (_slot, one) => { if (one) arrived.push(one) },
    failed: (_slot, maybe) => { said.push(maybe ? 'maybe' : 'not sent') },
    refused: () => { refused = true; said.push('refused') },
    doubted: () => { said.push('doubted') },
    save: one => { kept.set(one.input.clientMessageId, one) }, drop: id => { kept.delete(id) },
  })
  let sequence = 0, ids = 0
  const receipt = (input: Record<string, unknown>) => ({ ...PLACE, clientMessageId: input.clientMessageId, messageId: `m${++sequence}`, sequence: String(sequence) })
  return {
    outbox, calls, arrived, said, kept, signals, request,
    answers(next: typeof answer) { answer = next },
    /** Takes files and messages as a server does. */
    takes() { answer = (method, input) => (method === 'groups.send' ? receipt(input) : method === 'groups.files.begin' ? { uploadId: 'u' + input.name, offset: '0' } : { uploadId: input.uploadId, offset: '3', complete: true }) },
    receipt,
    write(text: string, ...names: string[]) {
      const clientMessageId = String(++ids).padStart(32, '0')
      if (names.length) addFiles(PLACE, names.map(name => new File(['abc'], name, { type: 'application/pdf' })))
      outbox.add(SLOT, { ...PLACE, clientMessageId, text, mentions: [] }, { memberId: 'mina', group: 'Atlas', channel: 'design' }, names.length ? takeFiles(SLOT) : undefined)
      return clientMessageId
    },
    sends: () => calls.filter(call => call.method === 'groups.send').map(call => call.input.text),
    /** What the chat shows of it. */
    shown: () => outbox.list(SLOT).map(one => `${one.input.text} ${one.state === 'sending' && outbox.silent(SLOT) ? 'waits' : one.state}${one.maybe && one.state === 'failed' ? ' maybe' : ''}`),
    seen: () => arrived.map(one => one.input.text),
  }
}
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
/** Files are read and hashed outside of timers. */
const until = (what: () => void) => vi.waitFor(what, { interval: 1 })
let visible: 'visible' | 'hidden' = 'visible', online = true

beforeEach(() => {
  vi.useFakeTimers()
  visible = 'visible'
  online = true
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible)
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
})
afterEach(() => { dropUploads(); resetUploads(); resetUploadHolds(); vi.useRealTimers(); vi.restoreAllMocks() })

it('sends a channel’s messages one at a time, in the order they were written', async () => {
  const c = computer()
  for (const text of ['One', 'Two', 'Three']) c.write(text)
  expect(c.shown()).toEqual(['One sending', 'Two sending', 'Three sending'])
  expect(c.sends()).toEqual(['One'])
  c.calls[0]!.resolve(c.receipt(c.calls[0]!.input))
  await pass()
  expect(c.sends()).toEqual(['One', 'Two'])
  c.takes()
  c.calls[1]!.resolve(c.receipt(c.calls[1]!.input))
  await pass()
  expect(c.seen()).toEqual(['One', 'Two', 'Three'])
  expect(c.shown()).toEqual([])
})

it('tries again quietly under the same ID after 1, 2, 4 and 8 seconds while the server can’t take it, and says so after half a minute', async () => {
  const c = computer(), at: number[] = [], began = Date.now()
  c.answers(method => { if (method === 'groups.send') at.push((Date.now() - began) / 1000); return 'unknown' })
  c.write('One')
  await pass(29_000)
  expect(at).toEqual([0, 1, 3, 7, 15, 23])
  expect(c.shown()).toEqual(['One sending'])
  expect(c.said).toEqual([])
  await pass(3_000)
  expect(c.shown()).toEqual(['One failed maybe'])
  expect(c.said).toEqual(['maybe'])
  expect(new Set(c.calls.map(call => call.input.clientMessageId)).size).toBe(1)
  // Then not by itself any more.
  const tries = at.length
  await pass(120_000)
  expect(at).toHaveLength(tries)
})

it.each([['busy', 'One failed'], ['rate_limited', 'One failed'], ['unknown', 'One failed maybe']])('says whether a message may have arrived after %s', async (code, shown) => {
  const c = computer()
  c.answers(() => code)
  c.write('One')
  await pass(GIVE_UP_MS + 8_000)
  expect(c.shown()).toEqual([shown])
})

it.each(['limit', 'invalid_request', 'trust_failed', 'cancelled'])('says at once that a message was not sent when trying again can’t help (%s)', async code => {
  const c = computer()
  c.answers(() => code)
  c.write('One')
  await pass()
  expect(c.shown()).toEqual(['One failed'])
  expect(c.sends()).toHaveLength(1)
})

it('goes on with the next message when one is given up, and shows that one above what came later', async () => {
  const c = computer()
  c.answers((_method, input) => (input.text === 'One' ? 'busy' : c.receipt(input)))
  const one = c.write('One')
  c.write('Two')
  await pass(20_000)
  expect(c.sends()).not.toContain('Two')
  await pass(12_000)
  expect(c.seen()).toEqual(['Two'])
  expect(c.outbox.list(SLOT)).toMatchObject([{ input: { text: 'One' }, state: 'failed', before: '1' }])
  // Tried again it is the newest.
  c.takes()
  c.outbox.retry(SLOT, one)
  expect(c.outbox.list(SLOT)[0]!.before).toBeUndefined()
  await pass()
  expect(c.seen()).toEqual(['Two', 'One'])
})

it('gives up all that waits soon after the first when the server stays busy', async () => {
  const c = computer()
  c.answers(() => 'busy')
  for (const text of ['One', 'Two', 'Three']) c.write(text)
  await pass(GIVE_UP_MS + 2_000)
  expect(c.shown()).toEqual(['One failed', 'Two failed', 'Three failed'])
})

it.each(['offline', 'timeout', 'unavailable', 'uncertain', 'disconnected'])('waits for an answer however long that takes, and says so after a moment (%s)', async code => {
  const c = computer()
  c.answers(() => code)
  c.write('One')
  c.write('Two')
  await pass(SILENT_MS - 1)
  expect(c.shown()).toEqual(['One sending', 'Two sending'])
  await pass(1)
  expect(c.shown()).toEqual(['One waits', 'Two waits'])
  await pass(3_600_000)
  expect(c.shown()).toEqual(['One waits', 'Two waits'])
  expect(c.said).toEqual([])
  c.takes()
  await pass(8_000)
  expect(c.seen()).toEqual(['One', 'Two'])
  // The next one says nothing of what is over.
  c.answers(() => undefined)
  c.write('Three')
  expect(c.shown()).toEqual(['Three sending'])
})

it('says that it waits when a server gives no answer at all, also with the first attempt still out', async () => {
  const c = computer()
  const one = c.write('One')
  c.write('Two')
  expect(c.sends()).toEqual(['One'])
  // One on its way is not let go of: nothing says yet that it is held up.
  c.outbox.remove(SLOT, one)
  await pass(SILENT_MS)
  expect(c.shown()).toEqual(['One waits', 'Two waits'])
  // The person lets go of it: the next one is asked at once, and still waits.
  c.outbox.remove(SLOT, one)
  expect(c.shown()).toEqual(['Two waits'])
  expect(c.sends()).toEqual(['One', 'Two'])
  expect([...c.kept.values()].map(({ input }) => input.text)).toEqual(['Two'])
  // What comes of the one let go of says nothing of the next.
  c.calls[0]!.resolve(c.receipt(c.calls[0]!.input))
  await pass(SILENT_MS)
  expect(c.shown()).toEqual(['Two waits'])
  c.calls[1]!.resolve(c.receipt(c.calls[1]!.input))
  await pass()
  expect(c.seen()).toEqual(['Two'])
  expect(c.outbox.silent(SLOT)).toBe(false)
  await pass(SILENT_MS)
  expect(c.outbox.silent(SLOT)).toBe(false)
})

it('has half a minute from the first answer of a server that can’t take it, whatever time there was none', async () => {
  const c = computer()
  c.answers(() => 'offline')
  c.write('One')
  await pass(600_000)
  c.answers(() => 'busy')
  await pass(8_000)
  // It answers: that is no wait for a connection.
  expect(c.shown()).toEqual(['One sending'])
  await pass(GIVE_UP_MS - 8_000)
  expect(c.shown()).toEqual(['One sending'])
  await pass(16_000)
  expect(c.shown()).toEqual(['One failed'])
})

it('keeps the phone awake for a file only while something can come of it', async () => {
  const c = computer()
  linkUploads(SLOT, c.request, false)
  c.write('The plan', 'plan.pdf')
  await pass(1000)
  expect(uploadSummary().count).toBe(0)
  c.answers(() => 'offline')
  linkUploads(SLOT, c.request, true)
  c.outbox.wake()
  await until(() => expect(c.calls.length).toBeGreaterThan(0))
  expect(uploadSummary().count).toBe(1)
  for (let at = 0; at < GIVE_UP_MS + 8_000; at += 1000) await pass(1000)
  expect(c.shown()).toEqual(['The plan waits'])
  expect(uploadSummary().count).toBe(0)
  // Nor again with each try after that, before the network or the app is back.
  const tries = c.calls.length
  for (let at = 0; at < 20_000; at += 1000) await pass(1000)
  expect(c.calls.length).toBeGreaterThan(tries)
  expect(uploadSummary().count).toBe(0)
  c.answers(() => undefined)
  c.signals.fire(true)
  await until(() => expect(uploadSummary().count).toBe(1))
  // Nor while nobody can say whether it may go, as after the person left the app.
  linkUploads(SLOT, c.request, false)
  c.calls.at(-1)!.reject({ code: 'offline' })
  await pass(1000)
  expect(uploadSummary().count).toBe(0)
  linkUploads(SLOT, c.request, true)
  c.outbox.wake()
  await until(() => expect(uploadSummary().count).toBe(1))
  c.takes()
  c.calls.at(-1)!.resolve({ uploadId: 'u1', offset: '3', complete: true })
  await until(() => expect(c.seen()).toEqual(['The plan']))
})

it('tries again at once when the network or the app comes back, with all its time again', async () => {
  const c = computer()
  c.answers(() => 'busy')
  c.write('One')
  online = false
  c.signals.fire()
  await pass(28_000)
  const before = c.calls.length
  online = true
  c.signals.fire()
  await pass()
  expect(c.calls).toHaveLength(before + 1)
  await pass(20_000)
  expect(c.shown()).toEqual(['One sending'])
  c.takes()
  c.signals.fire(true)
  await pass()
  expect(c.seen()).toEqual(['One'])
})

it('gives up on time although the phone tells every few seconds how strong its network is', async () => {
  const c = computer()
  c.answers((method, input) => (input.text === 'One' ? 'unknown' : c.receipt(input)))
  c.write('One')
  c.write('Two')
  for (let at = 0; at <= GIVE_UP_MS + 8_000; at += 3000) {
    c.signals.fire()
    await pass(3000)
  }
  expect(c.shown()).toEqual(['One failed maybe'])
  expect(c.seen()).toEqual(['Two'])
  // Nor is it tried each time.
  expect(c.sends().filter(text => text === 'One').length).toBeLessThan(9)
})

it('gives nothing up while the app is not on screen, however long that is, and goes on when it is back', async () => {
  const c = computer()
  c.answers(() => 'timeout')
  c.write('One')
  c.write('Two')
  await pass(5_000)
  visible = 'hidden'
  await pass(3_600_000)
  expect(c.shown()).toEqual(['One waits', 'Two waits'])
  // It is not tried for an hour either.
  expect(c.calls.length).toBeLessThan(12)
  visible = 'visible'
  c.takes()
  c.signals.fire(true)
  await pass()
  expect(c.seen()).toEqual(['One', 'Two'])
  expect(c.said).toEqual([])
})

it('has what waits and what was not sent kept as it stands, and nothing that arrived or was removed', async () => {
  const c = computer(), stands = () => [...c.kept.values()].map(one => `${one.input.text} ${one.state}`)
  const one = c.write('One'), two = c.write('Two')
  expect(stands()).toEqual(['One sending', 'Two sending'])
  c.calls[0]!.reject({ code: 'limit' })
  await pass()
  expect(stands()).toEqual(['One failed', 'Two sending'])
  c.calls[1]!.resolve(c.receipt(c.calls[1]!.input))
  await pass()
  expect(stands()).toEqual(['One failed'])
  c.outbox.retry(SLOT, one)
  expect(stands()).toEqual(['One sending'])
  c.calls[2]!.reject({ code: 'limit' })
  await pass()
  c.outbox.remove(SLOT, one)
  expect(stands()).toEqual([])
  expect(two).not.toBe(one)
  // One who signs out takes nothing of it back: that is for the phone's store to say.
  c.write('Three')
  c.outbox.signOut()
  expect(c.shown()).toEqual([])
})

it('puts what was kept before what is written now, and sends none of it before the channel can be written to, however long that takes', async () => {
  const before = computer()
  before.answers(() => 'limit')
  before.write('Given up')
  await pass()
  before.answers(() => undefined)
  before.write('Waits')
  const kept = [...before.kept.values()]
  await pass(1000)
  const later = computer()
  dropUploads()
  later.outbox.add(SLOT, { ...PLACE, clientMessageId: 'f'.repeat(32), text: 'New', mentions: [] }, { memberId: 'mina', group: 'Atlas', channel: 'design' })
  later.outbox.restore(kept)
  expect(later.shown()).toEqual(['Given up failed', 'Waits sending', 'New sending'])
  await pass(3_600_000)
  expect(later.shown()).toEqual(['Given up failed', 'Waits waits', 'New waits'])
  expect(later.sends()).toEqual([])
  // Then it has all its time: a server that is away for a while ends nothing.
  later.answers(() => 'unavailable')
  linkUploads(SLOT, later.request, true)
  later.outbox.wake()
  await pass(20_000)
  later.takes()
  await pass(10_000)
  expect(later.seen().sort()).toEqual(['New', 'Waits'])
  // The one that was not sent stays above them, also after the next start.
  expect([...later.kept.values()].map(one => [one.input.text, one.before])).toEqual([['Given up', '1']])
})

it('waits while the channel can’t be written to, and goes on once it can', async () => {
  const c = computer()
  c.takes()
  linkUploads(SLOT, c.request, false)
  c.write('One')
  await pass(5_000)
  expect(c.calls).toEqual([])
  expect(linkUploads(SLOT, c.request, true)).toBe(true)
  c.outbox.wake()
  await pass()
  expect(c.seen()).toEqual(['One'])
})

it('sends words written after a file only once the file’s message arrived', async () => {
  const c = computer()
  c.answers((method, input) => (method === 'groups.files.begin' ? { uploadId: 'u1', offset: '0' } : method === 'groups.send' ? c.receipt(input) : undefined))
  c.write('The plan', 'plan.pdf')
  c.write('What do you think?')
  await until(() => expect(c.calls.map(call => call.method)).toEqual(['groups.files.begin', 'groups.files.part']))
  // The phone keeps the app going meanwhile, as for a file to a computer.
  expect(uploadSummary()).toEqual({ count: 1, sent: 0, total: 3 })
  expect(c.sends()).toEqual([])
  c.calls[1]!.resolve({ uploadId: 'u1', offset: '3', complete: true })
  await until(() => expect(c.seen()).toEqual(['The plan', 'What do you think?']))
  expect(c.calls.find(call => call.method === 'groups.send')!.input.files).toEqual(['u1'])
  expect(uploadSummary().count).toBe(0)
})

it('goes on with a file from where the server has it', async () => {
  const c = computer()
  let had = 0, away = false
  const parts: unknown[] = []
  c.answers((method, input) => {
    if (away) return 'offline'
    if (method === 'groups.send') return c.receipt(input)
    // It takes one piece, then nothing for 25 seconds.
    if (method === 'groups.files.part') { parts.push(input.offset); had = Number(input.offset) + 1; away = had < 3 }
    return { uploadId: 'u1', offset: String(had), ...(had === 3 ? { complete: true } : {}) }
  })
  c.write('The plan', 'plan.pdf')
  await until(() => expect(parts).toEqual(['0']))
  await pass(25_000)
  away = false
  await pass(8_000)
  await until(() => expect(parts).toEqual(['0', '1']))
  await pass(25_000)
  expect(c.shown()).toEqual(['The plan waits'])
  away = false
  await pass(8_000)
  await until(() => expect(c.seen()).toEqual(['The plan']))
  expect(parts).toEqual(['0', '1', '2'])
})

it.each([['stays busy', 'busy'], ['refuses it', 'limit']])('does not hold the next message back when the server %s for a file', async (_why, code) => {
  const c = computer()
  c.answers((method, input) => (method === 'groups.send' ? c.receipt(input) : code))
  c.write('The plan', 'plan.pdf')
  c.write('Lunch?')
  await until(() => expect(c.calls.length).toBeGreaterThan(0))
  await pass(GIVE_UP_MS + 8_000)
  await until(() => expect(c.seen()).toEqual(['Lunch?']))
  // The message itself never went out: there is no doubt about it.
  expect(c.shown()).toEqual(['The plan failed'])
  expect(uploadSummary().count).toBe(0)
})

it('ends a message whose files still go up when the person stops it, and goes on with the next', async () => {
  const c = computer()
  c.answers((method, input) => (method === 'groups.files.begin' ? { uploadId: 'u1', offset: '0' } : method === 'groups.send' ? c.receipt(input) : undefined))
  const id = c.write('The plan', 'plan.pdf')
  c.write('Lunch?')
  await until(() => expect(c.calls).toHaveLength(2))
  c.outbox.stop(SLOT, id)
  expect(c.shown()).toEqual(['The plan failed', 'Lunch? sending'])
  await pass()
  expect(c.seen()).toEqual(['Lunch?'])
})

it('sends no two messages at once when one is stopped, tried again and stopped once more', async () => {
  const c = computer()
  c.answers((method, input) => (method === 'groups.files.begin' ? { uploadId: 'u1', offset: '0' } : method === 'groups.send' ? c.receipt(input) : undefined))
  const id = c.write('The plan', 'plan.pdf')
  await until(() => expect(c.calls).toHaveLength(2))
  for (let round = 0; round < 3; round++) {
    c.outbox.stop(SLOT, id)
    await pass()
    if (round === 2) c.takes()
    c.outbox.retry(SLOT, id)
    await pass()
  }
  await until(() => expect(c.seen()).toEqual(['The plan']))
  await pass(60_000)
  expect(c.sends()).toEqual(['The plan'])
})

it('takes the word of a page that a message arrived, sends the next at once, and never again that one', async () => {
  const c = computer()
  const id = c.write('One')
  c.write('Two')
  expect(c.outbox.unsure(SLOT)).toEqual([id])
  c.outbox.arrived(SLOT, id, { messageId: 'm9', sequence: '9', memberId: 'mina', text: 'One' } as Message)
  expect(c.seen()).toEqual(['One'])
  expect(c.sends()).toEqual(['One', 'Two'])
  c.calls[0]!.reject({ code: 'timeout' })
  await pass(60_000)
  expect(c.shown()).toEqual(['Two waits'])
  expect(c.sends().filter(text => text === 'One')).toHaveLength(1)
})

it('sends nothing more by itself once the channel is refused', async () => {
  const c = computer()
  c.answers((_method, input) => (input.text === 'One' ? 'access_denied' : c.receipt(input)))
  c.write('One')
  c.write('Two')
  await pass(60_000)
  expect(c.sends()).toEqual(['One'])
  expect(c.shown()).toEqual(['One failed', 'Two failed'])
  expect(c.said[0]).toBe('refused')
})

it('keeps nothing of a person who signed out, whatever comes of what was on its way', async () => {
  const c = computer()
  c.answers(method => (method === 'groups.files.begin' ? { uploadId: 'u1', offset: '0' } : undefined))
  c.write('One')
  c.write('The plan', 'plan.pdf')
  c.outbox.signOut()
  expect(c.shown()).toEqual([])
  c.calls.find(call => call.method === 'groups.send')!.reject({ code: 'access_denied' })
  await pass(60_000)
  expect(c.sends()).toEqual(['One'])
  expect(c.said).toEqual([])
  expect(c.seen()).toEqual([])
  expect(uploadSummary().count).toBe(0)
})
