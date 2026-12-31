import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AddInput, AddState } from '../../src/ui/groups/ownerComputer'
import { CALLS, SAID_FULL } from './fixtures/phoneGroupAnswers'

/**
 * Two phones of one person that ask the same computer at the same moment, and by chance under the same ID. Each has its
 * own copy of the app's code, so of all it holds in memory, and a secure storage of its own. The computer keeps its
 * records by phone and ID, and tells no phone of another.
 */
type Answer = AddState & { botId?: string }
type Kept = { state: Answer; bot: string }
const METHOD = 'routed.groups.phone.personal.'
const NAMES = ['Phone one', 'Phone two'] as const
const place = { groupId: 'atlas', memberId: 'jo' }
const input: AddInput = { groupId: 'atlas', channelId: 'd', mousseBotId: 'm1', snapshotId: 'a'.repeat(64), about: '', skills: [], abilities: [] }
const CONFIRM = { state: 'confirm_on_computer' } as const, ADDED = { state: 'added', botId: 'pip' } as const, UNKNOWN = { state: 'unknown' } as const
const ended = (code: 'not_confirmed' | 'expired' | 'stale_revision') => ({ state: 'refused', code }) as const

function studio() {
  const records = new Map<string, Kept>()
  const calls: { phone: string; call: string; opId: string }[] = []
  /** Answers that were given, and wait on their way to each phone. */
  const onTheWay = new Map<string, (() => void)[]>()
  let holds = false
  const keyOf = (phone: string, opId: string) => JSON.stringify([phone, opId])
  return {
    async rpc(phone: string, method: string, params: Record<string, any>): Promise<unknown> {
      const call = method.slice(METHOD.length), opId = params.opId as string, key = keyOf(phone, opId)
      calls.push({ phone, call, opId })
      if (call === 'add' && !records.has(key)) records.set(key, { state: CONFIRM, bot: params.mousseBotId as string })
      // As it is now, also if it takes its time to arrive.
      const answer = { ...records.get(key)?.state ?? UNKNOWN }
      if (holds) await new Promise<void>(resolve => { onTheWay.set(phone, [...onTheWay.get(phone) ?? [], resolve]) })
      return answer
    },
    set(phone: string, opId: string, state: Answer) { records.get(keyOf(phone, opId))!.state = state },
    /** The owner's yes to one: every other request for that bot is out of date from then on. */
    admit(phone: string, opId: string) {
      const mine = records.get(keyOf(phone, opId))!
      for (const other of records.values()) if (other !== mine && other.bot === mine.bot && other.state.state === 'confirm_on_computer') other.state = ended('stale_revision')
      mine.state = ADDED
    },
    hold() { holds = true },
    waiting: (phone: string) => onTheWay.get(phone)?.length ?? 0,
    arrive(phone: string) { const all = onTheWay.get(phone) ?? []; onTheWay.delete(phone); for (const go of all) go() },
    flow() { holds = false },
    sent: (phone: string, call: 'add' | 'status') => calls.filter(one => one.phone === phone && one.call === call).map(one => one.opId),
  }
}

async function phone(name: string, computer: ReturnType<typeof studio>) {
  const storage = new Map<string, string>()
  vi.resetModules()
  vi.doMock('../../src/storage', async original => ({ ...await original<typeof import('../../src/storage')>(), groupAddStorage: {
    isProtected: () => true,
    get: async (id: string) => storage.get(id) ?? null,
    set: async (id: string, text: string) => { storage.set(id, text) },
    remove: async (id: string) => { storage.delete(id) },
    keys: async () => [...storage.keys()],
  } }))
  const adds = await import('../../src/ui/groups/ownerAdds')
  const { SessionGroupBots } = await import('../../src/ui/groups/ownerComputer')
  const link = new SessionGroupBots({
    state: 'open', access: SAID_FULL, routedVersion: async () => CALLS,
    rpc: (method, params) => computer.rpc(name, method, params as Record<string, any>),
  })
  const where = { signIn: adds.signInOf({ profileId: 'sample', sessionId: name }), nodeId: 'studio', grant: 0, ...place }
  const { result } = renderHook(() => adds.useOwnerAdds(where, link))
  const add = () => result.current.of('m1')
  return {
    name, storage, module: adds,
    send: () => result.current.send(input),
    /** Where it stands on this phone, and in its words. */
    get state() { const now = add(); return now && { state: now.state, ...(now.code ? { code: now.code } : {}) } },
    get words() { const now = add(); return now && adds.addWords(now, 'Pip', 'Studio Mac', false) },
    get kept() { return [...storage.keys()] },
    get everything() { return JSON.stringify([add(), [...storage]]) },
    askEvery: adds.ASK_EVERY_MS,
  }
}
type Phone = Awaited<ReturnType<typeof phone>>

const wait = (ms = 20) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
/** Both phones, once each has asked for the same bot in the same moment, under the same ID. */
async function bothAsk(computer = studio()) {
  const one = await phone(NAMES[0], computer), two = await phone(NAMES[1], computer)
  expect(one.module).not.toBe(two.module)
  let ids: (string | undefined)[] = []
  act(() => { ids = [one.send(), two.send()] })
  await wait()
  const [opId] = ids
  expect(opId).toBeTruthy()
  expect(ids).toEqual([opId, opId])
  return { computer, phones: [one, two] as const, opId: opId! }
}
/** Each phone asked for its bot once, whatever came after. */
function askedOnce(computer: ReturnType<typeof studio>, opId: string) {
  for (const name of NAMES) {
    expect(computer.sent(name, 'add')).toEqual([opId])
    expect(new Set(computer.sent(name, 'status'))).toEqual(new Set([opId]))
  }
}
const ORDERS = [[0, 1], [1, 0]] as const

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  // The same chance on both phones.
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(array => { (array as unknown as Uint8Array).fill(7); return array })
})
afterEach(() => { cleanup(); vi.doUnmock('../../src/storage'); vi.resetModules(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('the same ID on two phones at the same moment', () => {
  const ENDS: Answer[] = [ended('not_confirmed'), ended('expired'), UNKNOWN]
  it.each(ORDERS.flatMap(([first, second]) => ENDS.map(end => [NAMES[first], end, first, second] as const)))('%s is told %o, and nothing changes for the other', async (_name, end, first, second) => {
    const { computer, phones, opId } = await bothAsk()
    const mine = phones[first], other = phones[second]
    for (const each of phones) {
      expect(each.state).toEqual(CONFIRM)
      expect(each.kept).toEqual([opId])
    }
    const before = other.storage.get(opId)
    computer.set(mine.name, opId, end)
    await wait(mine.askEvery)
    expect(mine.state).toEqual(end)
    // Not known is no end: it is kept.
    expect(mine.kept).toEqual(end === UNKNOWN ? [opId] : [])
    expect(other.state).toEqual(CONFIRM)
    expect(other.storage.get(opId)).toBe(before)

    // And the other way round: the other goes on to an end of its own.
    computer.set(other.name, opId, ADDED)
    await wait(mine.askEvery)
    expect(other.state).toEqual({ state: 'added' })
    expect(other.kept).toEqual([])
    expect(mine.state).toEqual(end)
    expect(mine.kept).toEqual(end === UNKNOWN ? [opId] : [])
    askedOnce(computer, opId)
  })

  it.each(ORDERS)('answers to both adds that cross on their way each reach their own phone (%i first)', async (first, second) => {
    const computer = studio()
    computer.hold()
    const { phones, opId } = await bothAsk(computer)
    const mine = phones[first], other = phones[second]
    for (const each of phones) {
      expect(computer.waiting(each.name)).toBe(1)
      expect(each.state).toEqual({ state: 'sending' })
      expect(each.kept).toEqual([opId])
    }
    computer.arrive(mine.name)
    await wait()
    expect(mine.state).toEqual(CONFIRM)
    expect(other.state).toEqual({ state: 'sending' })
    computer.flow()
    computer.arrive(other.name)
    await wait()
    expect(other.state).toEqual(CONFIRM)
    await wait(mine.askEvery)
    askedOnce(computer, opId)
  })

  it.each(ORDERS)('answers to both questions that cross end only what they are about (%i first)', async (first, second) => {
    const { computer, phones, opId } = await bothAsk()
    const mine = phones[first], other = phones[second]
    computer.set(mine.name, opId, ended('expired'))
    computer.set(other.name, opId, { state: 'adding' })
    computer.hold()
    await wait(mine.askEvery)
    // Both were asked and answered, and neither answer is there yet.
    for (const each of phones) {
      expect(computer.waiting(each.name)).toBe(1)
      expect(each.state).toEqual(CONFIRM)
    }
    computer.arrive(other.name)
    await wait()
    expect(other.state).toEqual({ state: 'adding' })
    expect(mine.state).toEqual(CONFIRM)
    expect(mine.kept).toEqual([opId])
    computer.flow()
    computer.arrive(mine.name)
    await wait()
    expect(mine.state).toEqual(ended('expired'))
    expect(mine.kept).toEqual([])
    expect(other.state).toEqual({ state: 'adding' })
    expect(other.kept).toEqual([opId])
    askedOnce(computer, opId)
  })

  it.each(ORDERS)('one is admitted, and the other ends as out of date without a word of the first (%i first)', async (first, second) => {
    const { computer, phones, opId } = await bothAsk()
    const mine: Phone = phones[first], other: Phone = phones[second]
    computer.admit(mine.name, opId)
    await wait(mine.askEvery)
    expect(mine.state).toEqual({ state: 'added' })
    expect(other.state).toEqual(ended('stale_revision'))
    expect(other.words).toBe('Something changed, so nothing was added. Look at it again.')
    for (const told of [other.words!, other.everything]) {
      expect(told).not.toMatch(/phone/i)
      expect(told).not.toContain('pip')
    }
    expect(phones.map(each => each.kept)).toEqual([[], []])
    // Both ended: nothing is asked any more, and neither is asked for again.
    const count = NAMES.map(name => computer.sent(name, 'status').length)
    await wait(mine.askEvery * 3)
    expect(NAMES.map(name => computer.sent(name, 'status').length)).toEqual(count)
    askedOnce(computer, opId)
  })
})
