import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addWords, forgetOwnerAdds, signInOf, useOwnerAdds } from '../../src/ui/groups/ownerAdds'
import { SessionGroupBots, type AddInput } from '../../src/ui/groups/ownerComputer'
import { ADD_ERRORS, CALLS, SAID_FULL, STATES, STATUS_EARLIER } from './fixtures/phoneGroupAnswers'

/** The phone's secure storage, which keeps whatever it is given. */
const safe = vi.hoisted(() => ({ values: new Map<string, string>() }))
vi.mock('../../src/storage', async original => ({ ...await original<typeof import('../../src/storage')>(), groupAddStorage: {
  isProtected: () => true,
  get: async (id: string) => safe.values.get(id) ?? null,
  set: async (id: string, text: string) => { safe.values.set(id, text) },
  remove: async (id: string) => { safe.values.delete(id) },
  keys: async () => [...safe.values.keys()],
} }))

const place = { groupId: 'g1', memberId: 'm-me' }
const input = { groupId: 'g1', channelId: 'c1', mousseBotId: 'b1', snapshotId: 's1', about: '', skills: [], abilities: [] } as unknown as AddInput
type Reply = Record<string, unknown>

/** The phone's real transport, on a connection whose computer answers as its own code does. */
function computer(answers: { add?: Reply; status?: Reply[] }) {
  const sent: { method: string; params: Record<string, unknown>; options: unknown; kept: string[] }[] = []
  const statuses = [...(answers.status ?? [])]
  const link = new SessionGroupBots({
    state: 'open', access: SAID_FULL, routedVersion: async () => CALLS,
    rpc: async (method: string, params: unknown, options?: unknown) => {
      sent.push({ method, params: params as Record<string, unknown>, options, kept: [...safe.values.keys()] })
      if (method.endsWith('.add')) return answers.add ?? STATES.confirm
      return statuses.length > 1 ? statuses.shift()! : statuses[0] ?? STATES.unknown
    },
  } as unknown as ConstructorParameters<typeof SessionGroupBots>[0])
  return { link, sent, adds: () => sent.filter(one => one.method.endsWith('.add')) }
}

beforeEach(() => {
  safe.values.clear()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})
afterEach(() => { cleanup(); forgetOwnerAdds(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('the computer’s answers, as its code makes them', () => {
  it.each(Object.keys(ADD_ERRORS) as (keyof typeof ADD_ERRORS)[])('reads `%s` of an add as the error’s own code', async code => {
    const { link } = computer({ add: ADD_ERRORS[code] })
    await expect(link.add(place.memberId, { ...input, opId: 'op1' })).rejects.toEqual({ code })
  })

  it('reads `earlier_access` of a status', async () => {
    const { link } = computer({ status: [STATUS_EARLIER] })
    await expect(link.status({ ...place, opId: 'op1' })).rejects.toEqual({ code: 'earlier_access' })
  })

  it.each([
    ['confirm', { state: 'confirm_on_computer' }], ['adding', { state: 'adding' }], ['added', { state: 'added', botId: '0123456789abcdef0123456789abcdef' }],
    ['expired', { state: 'refused', code: 'expired' }], ['notConfirmed', { state: 'refused', code: 'not_confirmed' }],
    ['stale', { state: 'refused', code: 'stale_revision' }], ['unknown', { state: 'unknown' }],
  ] as const)('reads the state `%s`', async (name, state) => {
    const { link } = computer({ status: [STATES[name]] })
    await expect(link.status({ ...place, opId: 'op1' })).resolves.toEqual(state)
  })

  it('sends an add once, without a key that the connection would answer again from', async () => {
    const { link, adds } = computer({})
    await link.add(place.memberId, { ...input, opId: 'op1' })
    expect(adds()).toHaveLength(1)
    expect(adds()[0]!.params).toMatchObject({ memberId: 'm-me', opId: 'op1' })
    expect(adds()[0]!.params).not.toHaveProperty('groupId')
    expect(adds()[0]!.options).toMatchObject({ replay: false })
    expect(adds()[0]!.options).not.toHaveProperty('idem')
  })
})

describe('an add the computer turned away', () => {
  async function send(add: Reply, status: Reply[]) {
    const where = { signIn: signInOf({ profileId: 'p1', sessionId: 's1' }), nodeId: 'studio', grant: 0, ...place }
    const machine = computer({ add, status })
    const { result } = renderHook(() => useOwnerAdds(where, machine.link))
    let opId: string | undefined
    act(() => { opId = result.current.send(input) })
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    return { ...machine, opId: opId!, now: () => result.current.of('b1')! }
  }

  it.each(Object.keys(ADD_ERRORS) as (keyof typeof ADD_ERRORS)[])('after `%s` is not known yet, says what the computer said, and is never sent again', async code => {
    const { opId, now, adds } = await send(ADD_ERRORS[code], [STATES.unknown])
    expect(now()).toMatchObject({ opId, state: 'unknown', turned: code })
    // Its ID was in secure storage before it went.
    expect(adds()[0]!.kept).toEqual([opId])
    const words = addWords(now(), 'Pip', 'Studio Mac', false)
    expect(words).toContain('isn’t known yet')
    expect(words).not.toMatch(/nothing was added|was added\./)
    // Kept, as it has no end, while the computer is asked where it stands.
    expect([...safe.values.keys()]).toEqual([opId])
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(adds()).toHaveLength(1)
    expect(now()).toMatchObject({ state: 'unknown', turned: code })
  })

  it('ends only by the computer’s word on status, and then is let go of', async () => {
    const { opId, now, adds } = await send(ADD_ERRORS.limit, [STATES.unknown, STATES.expired])
    expect(now()).toMatchObject({ opId, turned: 'limit' })
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(now()).toMatchObject({ state: 'refused', code: 'expired' })
    expect(now().turned).toBeUndefined()
    expect(safe.values.size).toBe(0)
    expect(adds()).toHaveLength(1)
  })

  it('takes the computer’s word that it has it after all', async () => {
    const { now } = await send(ADD_ERRORS.stale_revision, [STATES.confirm])
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(now()).toMatchObject({ state: 'confirm_on_computer' })
    expect(now().turned).toBeUndefined()
  })
})
