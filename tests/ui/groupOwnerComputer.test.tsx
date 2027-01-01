import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerView } from '../../src/connection/computerStore'
import { RealComputerSession } from '../../src/connection/computerSession'
import { accessOf, type Access } from '../../src/net/accessByPerson'
import { NetError } from '../../src/net/errors'
import type { GroupPermissionMethod, GroupSummary, Method, Reply } from '../../src/ui/groups/contract'
import type { KeptAdd } from '../../src/ui/groups/keptAdds'
import { ASK_EVERY_MS, forgetAdds, forgetOwnerAdds, KeptAdds, lostFullAccess, ownerComputer, OwnerComputers, type OwnerComputer } from '../../src/ui/groups/ownerAdds'
import { SessionGroupBots, type AddInput, type AddState, type Pending } from '../../src/ui/groups/ownerComputer'
import { forgetUnsettled } from '../../src/ui/groups/permissionCalls'
import { RolesAndBots } from '../../src/ui/groups/RolesAndBots'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { Directory } from '../../src/ui/groups/useGroups'
import { fakeComputer } from '../connection/helpers'
import { atlasChat } from './atlasChat'
import { atlasPermissions, calendar, freeBusy } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'
import { asSent, BOT, CALENDAR, CALLS, known, phoneListAnswer, SAID_FULL, SNAPSHOT, TOOL, validPhoneAdd } from './fixtures/phoneGroupAnswers'

/** The phone's secure storage. `fails`: what it can't do now; `loses`: it says it saved, and did not; `waits`: what a read waits for. */
const safe = vi.hoisted(() => ({ values: new Map<string, string>(), isProtected: true, fails: undefined as 'set' | 'get' | 'keys' | 'remove' | undefined, loses: false, waits: undefined as Promise<void> | undefined }))
vi.mock('../../src/storage', async original => {
  const able = (call: typeof safe.fails) => { if (safe.fails === call) throw new Error('unavailable') }
  return { ...await original<typeof import('../../src/storage')>(), groupAddStorage: {
    isProtected: () => safe.isProtected,
    get: async (id: string) => { await safe.waits; able('get'); return safe.values.get(id) ?? null },
    set: async (id: string, text: string) => { able('set'); if (!safe.loses) safe.values.set(id, text) },
    remove: async (id: string) => { able('remove'); safe.values.delete(id) },
    keys: async () => { able('keys'); return [...safe.values.keys()] },
  } }
})

let visibility: DocumentVisibilityState = 'visible'
beforeEach(() => {
  visibility = 'visible'
  safe.values.clear()
  Object.assign(safe, { isProtected: true, fails: undefined, loses: false, waits: undefined })
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})
/** The ID of every add that reached a computer, in the test that runs. */
const sentIds: string[] = []
afterEach(() => {
  cleanup(); forgetOwnerAdds(); forgetUnsettled(); vi.useRealTimers(); vi.restoreAllMocks()
  // In every test here: an add goes once, and never again under its ID.
  const ids = sentIds.splice(0)
  expect(ids).toEqual([...new Set(ids)])
})

const PREFIX = 'routed.groups.phone.personal.'
type Call = 'list' | 'add' | 'status'
const ADD = 'Add to #design', CONFIRM = 'Open Mousse on Studio Mac and confirm it there.', OPEN = 'Whether Pip was added isn’t known yet.'
const MOVED = 'Something changed, so nothing was added. This is how it is now: go through it again.'
const AWAY = 'Studio Mac can’t be reached now. Nothing is sent, and what you filled in stays here.'
/** After the computer turned the add away with a code: what it said, and that how it ended isn't known yet. */
const TURNED = (said: string) => `Studio Mac said that ${said}. It hasn’t said how this request ended, so whether Pip was added isn’t known yet. Nothing is sent again.`
const lost = (code = 'deadline_exceeded') => () => { throw new NetError(code) }
const MINE: Access = SAID_FULL
/** The computer's own word that it ended without a bot. */
const refused = (code: string) => () => ({ state: 'refused', code })
/** A call that the computer turns away. */
const refuse = (reason: string) => () => { throw new NetError('conflict', undefined, { reason }) }
/** The same as the computer says it itself. */
const says = (code: string) => () => ({ ok: false, error: { code, message: code } })
function held<T>() { let done!: (value: T) => void; const promise = new Promise<T>(resolve => { done = resolve }); return { promise, done } }
const wait = (ms = 20) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const press = (name: string | RegExp) => fireEvent.click(button(name))
const flip = (name: string | RegExp) => fireEvent.click(screen.getByRole('switch', { name }))

const atlas = () => atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
/** A computer with this person's bots, behind the phone's own transport. It says nothing by itself of what it adds. */
function computer(sample: ReturnType<typeof atlas>, name = 'Studio Mac', nodeId = 'studio') {
  const calls: { call: Call; params: Record<string, any> }[] = []
  /** Answers one call by hand from now on. */
  const by = new Map<Call, (params: any) => unknown>()
  const state = { version: CALLS, now: { state: 'confirm_on_computer' } as AddState & { botId?: string }, pending: [] as Pending[] }
  const own = (): Promise<Reply<'groups.personal.list'>> => sample.request('groups.personal.list', { groupId: 'atlas' })
  async function answer(call: Call, params: Record<string, any>) {
    const hand = by.get(call)
    if (hand) return hand(params)
    if (call === 'list') return { ...await own(), roles: structuredClone(sample.roles), pending: state.pending }
    if (call === 'add' && params.snapshotId !== (await own()).snapshotId) return refused('stale_revision')()
    return state.now
  }
  /** Each connection to it is one of its own. */
  const connect = (over: Partial<OwnerComputer> = {}): OwnerComputer => ({
    nodeId, name, grant: 0,
    link: new SessionGroupBots({
      state: 'open', access: MINE,
      routedVersion: async method => (method.startsWith('groups.phone.personal.') ? state.version : 0),
      rpc: async (method, params) => {
        const call = method.slice(PREFIX.length) as Call
        expect(method.startsWith(PREFIX)).toBe(true)
        calls.push({ call, params: params as Record<string, any> })
        if (call === 'add') sentIds.push((params as { opId: string }).opId)
        if (!known(params)) return refuse('not_available')()
        const said = await answer(call, params as Record<string, any>)
        return call === 'list' && !(said as { error?: unknown } | null)?.error ? asSent((params as { memberId: string }).memberId, said) : said
      },
    }),
    ...over,
  })
  return { calls, by, state, connect, own, away: { nodeId, name, grant: 0 } as OwnerComputer, sent: (call: Call) => calls.filter(one => one.call === call).map(one => one.params) }
}

function setup() {
  const sample = atlas()
  const studio = computer(sample)
  const { group, session } = sample
  const plain = session.request
  /** What the Group's own client was asked. */
  const asked: Method[] = []
  let without: GroupPermissionMethod[] = []
  session.request = (async (method: Method, input: any) => {
    asked.push(method)
    const answer = await plain(method as never, input as never) as any
    return method === 'groups.features' ? { methods: answer.methods.filter((one: GroupPermissionMethod) => !without.includes(one)) } : answer
  }) as typeof plain
  const reread = vi.fn()
  let version = 1
  let shown: { computers: readonly OwnerComputer[]; lost?: readonly string[]; key?: string; directory?: object } = { computers: [studio.connect()] }
  const directory = () => ({
        session, sessionVersion: 1, signInCheck: 1, version, groups: [group as GroupSummary], status: 'ready',
        current: () => true, canWrite: () => true, refresh: () => {}, reread, revalidate: async () => undefined, ...shown.directory,
  } as Directory)
  const element = () => (
    <OwnerComputers.Provider value={shown.computers}>
      <KeptAdds directory={directory()} lost={shown.lost} />
      <RolesAndBots key={shown.key} group={group} directory={directory()} />
    </OwnerComputers.Provider>
  )
  function info(first: Partial<typeof shown> = {}) {
    shown = { ...shown, ...first }
    const view = render(element())
    /** `next`: what is another by now. Without it, only the list was read anew. */
    const again = async (next: Partial<typeof shown> = {}) => { shown = { ...shown, ...next }; version++; await act(async () => { view.rerender(element()) }); await wait() }
    return { ...view, again }
  }
  /** Fills in Pip's sheet as far as the press. */
  async function begin(first: Partial<typeof shown> = {}) {
    const view = info(first)
    fireEvent.click(await screen.findByRole('button', { name: 'Add your bot' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Pip/ }))
    flip('#design')
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    return view
  }
  return { ...sample, studio, asked, reread, info, begin, without: (...methods: GroupPermissionMethod[]) => { without = methods } }
}
const offered = () => screen.queryByRole('button', { name: 'Add your bot' })
const sheet = () => screen.queryByRole('dialog')

describe('what the computer is asked', () => {
  const place = { groupId: 'atlas', memberId: 'jo' }
  const input: AddInput & { opId: string } = { opId: 'o1', groupId: 'atlas', channelId: 'd', mousseBotId: 'm1', snapshotId: 'a'.repeat(64), about: '', skills: [], abilities: [] }

  it('is nothing unless it offers all three calls', async () => {
    const rpc = vi.fn()
    const missing = new SessionGroupBots({ state: 'open', access: MINE, rpc, routedVersion: async method => (method.endsWith('.status') ? 0 : CALLS) })
    // From before the Group was named by the member: it would take the phone's own ID of it for one of its own.
    const older = new SessionGroupBots({ state: 'open', access: MINE, rpc, routedVersion: async () => 1 })
    const plain = new SessionGroupBots({ state: 'open', access: MINE, rpc })
    const silent = new SessionGroupBots({ state: 'open', access: MINE, rpc, routedVersion: async () => { throw new NetError('peer_offline') } })
    for (const one of [missing, older, plain, silent]) {
      expect(await one.offered()).toBe(false)
      await expect(one.list(place)).rejects.toMatchObject({ code: 'not_available' })
      await expect(one.add('jo', input)).rejects.toMatchObject({ code: 'not_available', unsent: true })
      await expect(one.status({ ...place, opId: 'o1' })).rejects.toMatchObject({ code: 'not_available' })
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('goes once, with its ID in it and no key for the connection to keep an answer under', async () => {
    const rpc = vi.fn(async (_method: string, _params: unknown, _options?: unknown) => ({ state: 'confirm_on_computer' }))
    const link = new SessionGroupBots({ state: 'open', access: MINE, routedVersion: async () => CALLS, rpc })
    await link.add('jo', input)
    const { groupId: _ours, ...chosen } = input
    expect(rpc.mock.calls).toEqual([['routed.groups.phone.personal.add', { memberId: 'jo', ...chosen }, { replay: false }]])
  })

  it('counts only with an answer that is one', async () => {
    const studio = computer(atlas())
    const { link } = studio.connect()
    const good = await link!.list(place) as Record<string, any>
    const pending = [{ opId: 'o1', mousseBotId: 'm1' }]
    studio.by.set('list', () => ({ ...good, pending: pending.map(one => ({ ...one, by: 'x' })), secret: 'x' }))
    expect(await link!.list(place)).toEqual({ ...good, pending })
    for (const bad of [{ snapshotId: 'x' }, { rolesVersion: 9 }, { roles: undefined }, { memberId: 'sam' }, { memberId: undefined }, { template: undefined }, { bots: {} }, { pending: undefined }, { pending: null }, { pending: { opId: 'o1', mousseBotId: 'm1' } }, { partial: true }, { next: 'more' }, { pending: [{ opId: '' }] }, { pending: [{ opId: 'o1', mousseBotId: 'm1' }, { opId: 'o2', mousseBotId: 'm1' }] }]) {
      studio.by.set('list', () => ({ ...good, ...bad }))
      await expect(link!.list(place)).rejects.toMatchObject({ code: 'cannot_check' })
    }
    for (const [n, bad] of [{}, { state: 'done' }, { state: 'refused' }, { state: 'refused', code: 'because' }, { state: 'added' }, { state: 'added', botId: 7 }, { state: 'unknown', code: 'expired' }].entries()) {
      studio.by.set('status', () => bad)
      await expect(link!.status({ ...place, opId: 'o1' })).rejects.toMatchObject({ code: 'cannot_check' })
      studio.by.set('add', () => bad)
      await expect(link!.add('jo', { ...input, opId: `o${n}` })).rejects.toMatchObject({ code: 'cannot_check' })
    }
  })

  it('goes only to a computer that lets the phone change things, whatever else it says of the phone', () => {
    const { link } = computer(atlas()).connect()
    const view = (over: object) => ({ nodeId: 'studio', link: 'open', listsState: 'live', access: MINE, session: { groupBots: link }, ...over }) as unknown as ComputerView
    const of = (over: object) => ownerComputer({ nodeId: 'studio', name: 'Studio Mac' }, view(over))
    expect(of({})).toEqual([{ nodeId: 'studio', name: 'Studio Mac', grant: 0, link }])
    expect(of({ link: 'connecting' })).toEqual([{ nodeId: 'studio', name: 'Studio Mac', grant: 0 }])
    for (const isMe of [true, false]) expect(of({ access: { level: 'full', isMe } })).toHaveLength(1)
    for (const other of [{ access: accessOf({ level: 'read' }) }, { access: accessOf({ level: 'off' }) }, { access: { level: 'read', isMe: true } }, { access: undefined }, { link: 'removed' }]) expect(of(other)).toEqual([])
  })
})

describe('a computer that lets the phone change nothing', () => {
  const place = { groupId: 'atlas', memberId: 'jo' }

  it.each<Access>([accessOf({ level: 'read' })!, accessOf({ level: 'off' })!, { level: 'read', isMe: true }, { level: 'off', isMe: true }])('offers nothing and is never asked (%o)', async access => {
    const { link } = fakeComputer({ access })
    const versions = vi.spyOn(link, 'routedVersion'), rpc = vi.spyOn(link, 'rpc')
    const session = new RealComputerSession({ nodeId: 'studio', leaf: link })
    expect(session.groupBots).toBeUndefined()
    const { info } = setup()
    info({ computers: ownerComputer({ nodeId: 'studio', name: 'Studio Mac' }, { nodeId: 'studio', link: 'open', listsState: 'live', access, session }) })
    await screen.findByRole('button', { name: /^Notes/ })
    await wait()
    expect(offered()).toBeNull()
    expect([versions.mock.calls, rpc.mock.calls]).toEqual([[], []])
    session.close()
  })

  it('is what offers it otherwise', () => {
    const { link } = fakeComputer({ access: MINE })
    const session = new RealComputerSession({ nodeId: 'studio', leaf: link })
    expect(session.groupBots).toBeInstanceOf(SessionGroupBots)
    session.close()
  })

  it.each<Access | undefined>([accessOf({ level: 'read' }), { level: 'read', isMe: true }, undefined])('stops at once when it becomes one, also for a call that waits (%o)', async access => {
    let now: Access | undefined = MINE
    const answer = held<unknown>()
    const rpc = vi.fn(() => answer.promise)
    const link = new SessionGroupBots({ state: 'open', get access() { return now }, routedVersion: async () => CALLS, rpc })
    const waiting = link.status({ ...place, opId: 'o1' })
    const ended = expect(waiting).rejects.toMatchObject({ code: 'closed' })
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1))
    now = access
    answer.done({ state: 'added', botId: 'pip' })
    await ended
    expect(await link.offered()).toBe(false)
    await expect(link.list(place)).rejects.toMatchObject({ code: 'not_available' })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('takes no late answer from a connection that ended, also when access is there again', async () => {
    let state: 'open' | 'closed' = 'open'
    const answer = held<unknown>()
    const rpc = vi.fn(() => answer.promise)
    const link = new SessionGroupBots({ get state() { return state }, access: MINE, routedVersion: async () => CALLS, rpc })
    const ended = expect(link.status({ ...place, opId: 'o1' })).rejects.toMatchObject({ code: 'closed' })
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1))
    state = 'closed'
    answer.done({ state: 'added', botId: 'pip' })
    await ended
  })
})

describe('Add your bot', () => {
  it('shows nowhere without a computer that offers it, or a Group that gives its roles', async () => {
    const { info, studio, asked, without } = setup()
    studio.state.version = 0
    const view = info()
    await screen.findByRole('button', { name: /^Notes/ })
    await wait()
    expect(offered()).toBeNull()
    for (const computers of [[], [studio.away]]) {
      await view.again({ computers })
      expect(offered()).toBeNull()
    }
    studio.state.version = CALLS
    without('groups.roles.list')
    await view.again({ computers: [studio.connect()] })
    expect(offered()).toBeNull()
    without()
    await view.again()
    expect(offered()).toBeVisible()
    // The Group's own client was asked for none of it, though it names the calls.
    expect(asked.filter(method => method.startsWith('groups.personal.'))).toEqual([])
    // The computer, once it offers it, whether it is in this Group.
    expect(studio.calls).toEqual([{ call: 'list', params: { memberId: 'jo' } }])
  })

  it('stands under "Bots" while the Group has none to list', async () => {
    const { info, group } = setup(), above = () => offered()?.closest('section')
    const view = info()
    await screen.findByRole('button', { name: 'Add your bot' })
    expect([above()?.getAttribute('aria-label'), above()?.querySelector('h3')?.textContent]).toEqual(['What bots can do', 'What bots can do'])
    group.bots = group.bots.map(bot => ({ ...bot, inactive: true }))
    await view.again()
    expect([above()?.getAttribute('aria-label'), above()?.querySelector('h3')?.textContent]).toEqual(['Bots', 'Bots'])
  })

  it('is confirmed on the computer, and done only once that says so', async () => {
    const { begin, studio, reread, asked } = setup()
    await begin()
    expect(screen.getByText('You confirm it on Studio Mac.')).toBeVisible()
    press(ADD)
    expect(await screen.findByText(CONFIRM)).toBeVisible()
    expect(screen.getByRole('switch', { name: '#design' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: ADD })).toBeNull()
    expect(studio.sent('status')).toEqual([])
    await wait(ASK_EVERY_MS)
    const [added] = studio.sent('add')
    expect(added).toMatchObject({ memberId: 'jo', channelId: 'd', mousseBotId: 'm1', snapshotId: expect.stringMatching(/^[0-9a-f]{64}$/), privateAnswers: [] })
    expect((added!.abilities as { to: unknown[] }[]).every(one => !one.to.length)).toBe(true)
    expect(studio.sent('status')).toEqual([{ memberId: 'jo', opId: added!.opId }])
    studio.state.now = { state: 'adding' }
    await wait(ASK_EVERY_MS)
    expect(screen.getByText('Adding…')).toBeVisible()
    expect(screen.queryByText(/was added/)).toBeNull()
    expect(reread).not.toHaveBeenCalled()
    studio.state.now = { state: 'added', botId: 'pip' }
    await wait(ASK_EVERY_MS)
    expect(sheet()).toBeNull()
    expect(reread).toHaveBeenCalled()
    expect(studio.sent('add')).toHaveLength(1)
    expect(asked.filter(method => method.startsWith('groups.personal.'))).toEqual([])
  })

  it('asks nothing while the app is away, and at once on the return', async () => {
    const { begin, studio } = setup()
    await begin()
    press(ADD)
    await screen.findByText(CONFIRM)
    visibility = 'hidden'
    await wait(ASK_EVERY_MS * 3)
    expect(studio.sent('status')).toEqual([])
    visibility = 'visible'
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(studio.sent('status')).toHaveLength(1)
  })

  it('starts at Only me and Nobody, with no calendar chosen, whatever it is offered with', async () => {
    const { begin, own, studio } = setup()
    own.template.abilities = [freeBusy([calendar('work', 'd1', { on: true })], { to: [{ kind: 'everyone' }] })]
    own.template.privateAnswers = [{ kind: 'person', memberId: 'kim' }]
    await begin()
    press(ADD)
    await waitFor(() => expect(studio.sent('add')).toEqual([expect.objectContaining({ privateAnswers: [], abilities: [expect.objectContaining({ to: [], scope: [], tools: [] })] })]))
  })
})

describe('An @ for one of their own bots that is not in the Group', () => {
  afterEach(forgetUnconfirmedSends)
  const box = () => screen.getAllByRole('textbox', { name: /^Message/ }).at(-1) as HTMLTextAreaElement
  const put = (value: string, caret = value.length) => fireEvent.change(box(), { target: { value, selectionStart: caret, selectionEnd: caret } })
  const rows = () => screen.queryAllByRole('option').map(option => option.getAttribute('aria-label')!)
  const marked = () => [...document.querySelectorAll('.m-composer__marks > mark.is-name')].map(mark => mark.lastChild!.textContent)
  const PIP = 'Add Pip, Your bot · not in this Group yet'
  /** #design, as Jo writes there. `came`: the Group has Pip from now on, as its next answers say. */
  async function open(computers?: (studio: ReturnType<typeof computer>) => readonly OwnerComputer[]) {
    const all = setup(), { studio, group, session } = all
    session.namesReaders = true
    const shown = computers?.(studio) ?? [studio.connect()]
    let version = 1
    const directory = () => ({
      session, sessionVersion: 1, signInCheck: 1, version, groups: [group as GroupSummary], status: 'ready',
      current: () => true, canWrite: () => true, refresh: () => {}, reread: all.reread, revalidate: async () => undefined,
    } as unknown as Directory)
    const element = () => (
      <OwnerComputers.Provider value={shown}>
        <KeptAdds directory={directory()} />
        <ChannelScreen directory={directory()} summary={{ ...group } as GroupSummary} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />
      </OwnerComputers.Provider>
    )
    const view = render(element())
    await screen.findByText(/They look lovely/)
    await wait()
    const came = async (name = 'Pip', botId = 'pip') => {
      const plain = session.request
      group.bots.push({ botId, name, ownerMemberId: 'jo', online: false })
      all.own.bots[0]!.joined = true
      group.revision = `${Number(group.revision) + 1}`
      session.request = (async (method: Method, input: any) => {
        const answer = await plain(method as never, input as never) as any
        return method === 'groups.channels.info' ? { ...answer, botIds: [...new Set([...answer.botIds, botId])] } : answer
      }) as typeof plain
      version++
      await act(async () => { view.rerender(element()) })
      await wait()
    }
    return { ...all, came }
  }

  it('asks the computers for them only once somebody is at the box, and lists them after those who are there', async () => {
    const { studio } = await open()
    await wait()
    expect(studio.calls).toEqual([])
    fireEvent.focus(box())
    await wait()
    expect(studio.calls.map(one => one.call)).toEqual(['list'])
    put('@')
    // Notes is in the Group already, so only Pip can come.
    expect(rows().slice(-2)).toEqual([expect.stringMatching(/^Tag channel/), PIP])
    put('@pi')
    expect(rows()).toEqual([PIP])
    // Its whole name typed out names nobody, and sends nothing but words.
    put('@pip ')
    expect([box().value, marked()]).toEqual(['@pip ', []])
  })

  it('moves no row that is there for those who come late: they come with the next letter', async () => {
    const { studio, own } = setup(), answer = held<unknown>()
    own.bots.push({ mousseBotId: 'm4', name: 'Nutmeg', about: '', joined: false })
    studio.by.set('list', () => answer.promise)
    await open(() => [studio.connect()])
    fireEvent.focus(box())
    put('@n')
    const first = rows()
    expect(first).toEqual(['Tag Notes, Your bot', expect.stringMatching(/^Tag channel/)])
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    answer.done({ ...await studio.own(), roles: structuredClone(atlas().roles), pending: [] })
    await wait()
    expect([rows(), screen.getAllByRole('option').findIndex(row => row.getAttribute('aria-selected') === 'true')]).toEqual([first, 1])
    put('@nu')
    expect(rows()).toEqual(['Add Nutmeg, Your bot · not in this Group yet'])
  })

  it('moves none of them either as a second computer answers later', async () => {
    const { studio, own } = setup(), laptop = computer(atlas(), 'Laptop', 'laptop'), answer = held<unknown>()
    own.bots.push({ mousseBotId: 'm4', name: 'Pixel', about: '', joined: false })
    laptop.by.set('list', () => answer.promise)
    await open(() => [studio.connect(), laptop.connect()])
    fireEvent.focus(box())
    await wait()
    put('@pi')
    const first = rows()
    expect(first).toHaveLength(2)
    answer.done({ ...await laptop.own(), roles: structuredClone(atlas().roles), pending: [] })
    await wait()
    expect(rows()).toEqual(first)
    put('@pip')
    expect(rows()).toHaveLength(2)
  })

  it('opens what adds it, with the bot and the channel chosen, and names it where it was asked for once it is there', async () => {
    const { studio, came } = await open()
    fireEvent.focus(box())
    put('Hey @pi can you look?', 7)
    await wait()
    fireEvent.click(screen.getByRole('option', { name: PIP }))
    await wait()
    expect(box().value).toBe('Hey @pi can you look?')
    expect(screen.getByRole('switch', { name: '#design' })).toBeChecked()
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    press(ADD)
    await screen.findByText(CONFIRM)
    expect(studio.sent('add')).toEqual([expect.objectContaining({ mousseBotId: 'm1', channelId: 'd' })])
    studio.state.now = { state: 'added', botId: 'pip' }
    await wait(ASK_EVERY_MS)
    expect([box().value, marked()]).toEqual(['Hey @pi can you look?', []])
    // Another one of that name, from elsewhere, is not the one.
    await came('Pip', 'other')
    expect(marked()).toEqual([])
    await came()
    expect([box().value, marked()]).toEqual(['Hey @Pip can you look?', ['Pip']])
  })

  const pick = async () => {
    await wait()
    fireEvent.click(screen.getByRole('option', { name: PIP }))
    await waitFor(() => expect(button(ADD)).toBeEnabled())
  }
  it('names it also when the sheet was closed while the computer waits', async () => {
    const { came } = await open()
    fireEvent.focus(box())
    put('Hey @pi')
    await pick()
    press('Close')
    put('Or @pi')
    await pick()
    press(ADD)
    await screen.findByText(CONFIRM)
    press('Close')
    await came()
    expect([box().value.trim(), marked()]).toEqual(['Or @Pip', ['Pip']])
  })

  it('names nobody after one that was not asked for in the end, also when one of that name comes from elsewhere', async () => {
    const { came } = await open()
    fireEvent.focus(box())
    put('Hey @pi')
    await pick()
    press('Close')
    await came()
    expect([box().value, marked()]).toEqual(['Hey @pi', []])
  })

  it('names nobody where the words have gone meanwhile, or are for somebody alone', async () => {
    for (const change of [() => put('Never mind'), () => fireEvent.click(button('Write privately'))]) {
      const { studio, came } = await open()
      await screen.findByRole('button', { name: 'Write privately' })
      fireEvent.focus(box())
      put('Hey @pi')
      await wait()
      fireEvent.click(screen.getByRole('option', { name: PIP }))
      await waitFor(() => expect(button(ADD)).toBeEnabled())
      press(ADD)
      await screen.findByText(CONFIRM)
      studio.state.now = { state: 'added', botId: 'pip' }
      await wait(ASK_EVERY_MS)
      change()
      const { value } = box()
      await came()
      expect([box().value, marked()]).toEqual([value, []])
      cleanup()
      forgetUnconfirmedSends()
    }
  })

  it('is not offered by a computer that can’t be reached', async () => {
    await open(studio => [studio.away])
    fireEvent.focus(box())
    put('@pi')
    await wait()
    expect(rows()).toEqual([])
  })

  it('is not offered in a private box, which asks no computer', async () => {
    const { studio } = await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Write privately' }))
    fireEvent.focus(box())
    put('@')
    await wait()
    const added = () => rows().filter(row => row.startsWith('Add '))
    expect(added()).toEqual([])
    expect(studio.calls).toEqual([])
    // Nor does one that was listed stay as the box is closed.
    put('')
    fireEvent.click(button('Write privately'))
    await wait()
    put('@')
    expect(added()).toEqual([PIP])
    fireEvent.click(button('Write privately'))
    expect([rows().length > 0, added()]).toEqual([true, []])
  })
})

describe('what the computer would refuse whole', () => {
  it('saves and sends nothing while the text does not fit, and goes on once it does', async () => {
    const { begin, studio } = setup()
    await begin()
    const write = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: 'For the Group to read' }), { target: { value } })
    write('a'.repeat(2001))
    expect(screen.getByText('This text is too long. Use at most 2,000 characters.')).toBeVisible()
    expect(button(ADD)).toBeDisabled()
    press(ADD)
    await wait()
    expect(safe.values.size).toBe(0)
    expect(studio.sent('add')).toEqual([])
    write(`Finds\u0000 a time ${'a'.repeat(1900)}`)
    expect(button(ADD)).toBeEnabled()
    press(ADD)
    await waitFor(() => expect(studio.sent('add')).toEqual([expect.objectContaining({ about: `Finds a time ${'a'.repeat(1900)}` })]))
  })

  it('holds back a bot whose own words are too long already', async () => {
    const { own, info, studio } = setup()
    own.bots[0]!.about = 'a'.repeat(2001)
    info()
    fireEvent.click(await screen.findByRole('button', { name: 'Add your bot' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Pip/ }))
    flip('#design')
    await wait()
    expect(screen.getByText('This text is too long. Use at most 2,000 characters.')).toBeVisible()
    expect(button(ADD)).toBeDisabled()
    expect(studio.sent('add')).toEqual([])
  })

  it('sends each calendar that is on with its tool, and none that is gone or has changed', async () => {
    const { begin, own, studio } = setup()
    own.template.abilities = [freeBusy([calendar('work', 'd1'), calendar('team', 'd2'), calendar('home'), calendar('club', 'd3')])]
    const view = await begin()
    fireEvent.click(button(/^See when I’m free/))
    flip('Kim')
    for (const name of [/^Work/, /^Team/, /^Club/]) flip(name)
    press('Done')
    // One goes and one changes before Add: neither is sent, nor the yes to it.
    own.template.abilities = [freeBusy([calendar('work', 'd1'), calendar('team'), calendar('home'), calendar('club', 'd4')])]
    await view.again()
    await waitFor(() => expect(button('Look again')).toBeEnabled())
    press('Look again')
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    press(ADD)
    await waitFor(() => expect(studio.sent('add')).toHaveLength(1))
    const [ability] = studio.sent('add')[0]!.abilities as { scope: string[]; tools: { id: string; digest: string }[] }[]
    expect(ability).toMatchObject({ scope: ['work'], tools: [{ id: 'work', digest: 'd1' }] })
  })
})

describe('an answer that is lost', () => {
  it('to the add: it is not known, and nothing sends it again', async () => {
    const { begin, studio } = setup()
    await begin()
    studio.by.set('add', lost())
    studio.by.set('status', () => ({ state: 'unknown' }))
    press(ADD)
    expect(await screen.findByText(OPEN)).toBeVisible()
    await wait(ASK_EVERY_MS)
    expect(screen.getByText(OPEN)).toBeVisible()
    expect(within(sheet()!).queryByRole('button', { name: /again|add to/i })).toBeNull()
    expect(studio.sent('add')).toHaveLength(1)
    // Nothing of it is kept where it is not safe.
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(studio.sent('add')[0]!.opId)
  })

  it('or that says nothing: it is only asked about, however long nobody can say', async () => {
    const { begin, studio } = setup()
    await begin()
    studio.state.now = { state: 'unknown' }
    press(ADD)
    expect(await screen.findByText(OPEN)).toBeVisible()
    await wait(15 * 60_000)
    // The phone never decides that it is over, and shows no time of its own.
    expect(screen.getByText(OPEN)).toBeVisible()
    expect(button('Check status')).toBeEnabled()
    expect(studio.sent('add')).toHaveLength(1)
    expect(new Set(studio.sent('status').map(params => params.opId))).toEqual(new Set([studio.sent('add')[0]!.opId]))
  })

  it('to the add, which came all the same: the next question says so', async () => {
    const { begin, studio } = setup()
    await begin()
    studio.by.set('add', lost())
    press(ADD)
    await screen.findByText(OPEN)
    expect(button('Check status')).toBeVisible()
    await wait(ASK_EVERY_MS)
    expect(screen.getByText(CONFIRM)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull()
    expect(studio.sent('add')).toHaveLength(1)
  })

  it('to the question where it stands: what was known stays, and it is asked again', async () => {
    const { begin, studio } = setup()
    await begin()
    press(ADD)
    await screen.findByText(CONFIRM)
    for (const answer of [lost(), lost('peer_offline'), () => ({ state: 'done' })]) {
      studio.by.set('status', answer)
      await wait(ASK_EVERY_MS)
      expect(screen.getByText(CONFIRM)).toBeVisible()
    }
    studio.by.clear()
    studio.state.now = { state: 'added', botId: 'pip' }
    await wait(ASK_EVERY_MS)
    expect(sheet()).toBeNull()
  })

  it('to the list: nothing of an answer that is not one shows, and it can be read again', async () => {
    const { info, studio } = setup()
    studio.by.set('list', () => ({ bots: [{ mousseBotId: 'm1', name: 'Pip' }] }))
    info()
    fireEvent.click(await screen.findByRole('button', { name: 'Add your bot' }))
    expect(await screen.findByText('Could not load your bots from Studio Mac.')).toBeVisible()
    expect(screen.queryByText('Pip')).toBeNull()
    studio.by.clear()
    press('Try again')
    expect(await screen.findByRole('button', { name: /^Pip/ })).toBeEnabled()
    expect(screen.getByRole('heading', { name: 'Your bots on Studio Mac' })).toBeVisible()
  })
})

describe('an add that the computer refuses', () => {
  it.each([
    [{ state: 'added', botId: 'pip' }, undefined],
    [{ state: 'refused', code: 'not_confirmed' }, 'This wasn’t confirmed on Studio Mac, so nothing was added.'],
  ] as const)('or takes says so in its first answer too (%o)', async (now, words) => {
    const { begin, studio } = setup()
    await begin()
    studio.by.set('add', () => now)
    press(ADD)
    if (words) expect(await screen.findByText(words)).toBeVisible()
    else await waitFor(() => expect(sheet()).toBeNull())
    await wait(ASK_EVERY_MS)
    expect(studio.sent('status')).toEqual([])
  })

  it('for an outdated list: the owner looks again, and presses again', async () => {
    const { begin, group, roles, studio } = setup()
    await begin()
    fireEvent.click(button(/^Create events/))
    flip('Kim')
    flip('@Design')
    flip('Sam')
    press('Done')
    studio.by.set('add', () => {
      group.members = group.members.filter(member => member.memberId !== 'kim')
      roles.roles = []
      roles.version = 4
      return refused('stale_revision')()
    })
    press(ADD)
    expect(await screen.findByText(MOVED)).toBeVisible()
    await wait(ASK_EVERY_MS)
    expect(studio.sent('add')).toHaveLength(1)
    expect(studio.sent('status')).toEqual([])
    studio.by.clear()
    await waitFor(() => expect(button('Look again')).toBeEnabled())
    press('Look again')
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    press(ADD)
    expect(await screen.findByText(CONFIRM)).toBeVisible()
    const [first, second] = studio.sent('add')
    expect(second!.opId).not.toBe(first!.opId)
    expect(second!.snapshotId).not.toBe(first!.snapshotId)
    // Neither the role nor the person that is gone is carried along.
    expect((second!.abilities as { to: unknown[] }[]).map(one => one.to)).toEqual([[], [], [{ kind: 'person', memberId: 'sam' }]])
  })

  it.each([
    ['not_confirmed', 'This wasn’t confirmed on Studio Mac, so nothing was added.'],
    ['expired', 'Nobody confirmed this on Studio Mac in time, so nothing was added.'],
    ['cannot_check', 'Studio Mac couldn’t check who may read this, so nothing was added.'],
    ['not_available', 'This isn’t possible right now. Nothing was added.'],
  ] as const)('says why (%s), and another takes a new look and is a new one', async (code, words) => {
    const { begin, studio } = setup()
    await begin()
    press(ADD)
    await screen.findByText(CONFIRM)
    studio.state.now = { state: 'refused', code }
    await wait(ASK_EVERY_MS)
    expect(screen.getByText(words)).toBeVisible()
    expect(screen.queryByRole('button', { name: ADD })).toBeNull()
    expect(screen.getByRole('switch', { name: '#design' })).toBeDisabled()
    await waitFor(() => expect(button('Look again')).toBeEnabled())
    press('Look again')
    expect(screen.queryByText(words)).toBeNull()
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    expect(studio.sent('add')).toHaveLength(1)
    studio.state.now = { state: 'confirm_on_computer' }
    press(ADD)
    expect(await screen.findByText(CONFIRM)).toBeVisible()
    const [first, second] = studio.sent('add')
    expect(second!.opId).not.toBe(first!.opId)
  })

  it('asks for no new yes until what is there now was read and looked at', async () => {
    const { begin, studio } = setup()
    const view = await begin()
    studio.by.set('list', lost())
    studio.by.set('add', refused('stale_revision'))
    press(ADD)
    await screen.findByText(MOVED)
    await wait()
    expect(screen.queryByRole('button', { name: ADD })).toBeNull()
    expect(button('Look again')).toBeDisabled()
    studio.by.clear()
    await view.again()
    // Also when this phone sees no difference: the computer did.
    press('Look again')
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    expect(studio.sent('add')).toHaveLength(1)
  })

  it('is not offered while the Group’s roles are others than the list was made with', async () => {
    const { begin, roles, studio } = setup()
    const view = await begin()
    const good = await studio.connect().link!.list({ groupId: 'atlas', memberId: 'jo' })
    studio.by.set('list', () => structuredClone(good))
    roles.version = 4
    await view.again()
    expect(await screen.findByText('The roles changed just now, so nothing can be added yet.')).toBeVisible()
    expect(button(ADD)).toBeDisabled()
    studio.by.clear()
    press('Read the roles again')
    await waitFor(() => expect(button('Look again')).toBeEnabled())
  })
})

describe('a computer that goes away', () => {
  it('keeps what was filled in, sends nothing, and goes on when it is back', async () => {
    const { begin, studio, asked } = setup()
    const view = await begin()
    fireEvent.change(screen.getByRole('textbox', { name: 'For the Group to read' }), { target: { value: 'Finds a time' } })
    const before = studio.calls.length
    await view.again({ computers: [studio.away] })
    expect(screen.getByText(AWAY)).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'For the Group to read' })).toHaveValue('Finds a time')
    expect(button(ADD)).toBeDisabled()
    expect(studio.calls).toHaveLength(before)
    await view.again({ computers: [studio.connect()] })
    expect(screen.queryByText(AWAY)).toBeNull()
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    press(ADD)
    await screen.findByText(CONFIRM)
    expect(studio.sent('add')).toEqual([expect.objectContaining({ about: 'Finds a time' })])
    expect(asked.filter(method => method.startsWith('groups.personal.'))).toEqual([])
  })

  it('says that nothing is known meanwhile, and is asked at once when it is back', async () => {
    const { begin, studio } = setup()
    const view = await begin()
    press(ADD)
    await screen.findByText(CONFIRM)
    await view.again({ computers: [studio.away] })
    expect(screen.getByText('Studio Mac can’t be reached now. Whether Pip was added isn’t known yet.')).toBeVisible()
    await wait(ASK_EVERY_MS * 2)
    expect(studio.sent('status')).toEqual([])
    await view.again({ computers: [studio.connect()] })
    expect(new Set(studio.sent('status').map(params => params.opId))).toEqual(new Set([studio.sent('add')[0]!.opId]))
    expect(screen.getByText(CONFIRM)).toBeVisible()
  })

  it('is asked nothing once it no longer offers it', async () => {
    const { begin, studio } = setup()
    const view = await begin()
    const before = studio.calls.length
    studio.state.version = 0
    await view.again({ computers: [studio.connect()] })
    expect(screen.queryByRole('button', { name: ADD })).toBeNull()
    expect(studio.calls).toHaveLength(before)
  })
})

describe('an add that is not settled', () => {
  it('that only the computer lists is only asked about', async () => {
    const { info, studio } = setup()
    studio.state.pending = [{ opId: 'old', mousseBotId: 'm1' }]
    studio.state.now = { state: 'unknown' }
    info()
    fireEvent.click(await screen.findByRole('button', { name: 'Add your bot' }))
    const row = await screen.findByRole('button', { name: /^Pip/ })
    await waitFor(() => expect(row).toHaveTextContent('Not confirmed yet'))
    expect(row).toBeDisabled()
    expect(screen.getByText(OPEN)).toBeVisible()
    await waitFor(() => expect(button('Check status')).toBeEnabled())
    const before = studio.sent('status').length
    press('Check status')
    await wait()
    expect(studio.sent('status').length).toBeGreaterThan(before)
    expect(new Set(studio.sent('status').map(params => params.opId))).toEqual(new Set(['old']))
    expect(studio.sent('add')).toEqual([])
    // It ends there, and the way is free.
    studio.state.pending = []
    studio.state.now = { state: 'refused', code: 'expired' }
    await wait(ASK_EVERY_MS)
    expect(screen.getByText(/^Nobody confirmed this on Studio Mac in time/)).toBeVisible()
    await waitFor(() => expect(button(/^Pip/)).toBeEnabled())
  })

  it('is asked about on the return to the app, which opens Group info anew', async () => {
    const { begin, studio, reread } = setup()
    const view = await begin()
    press(ADD)
    await screen.findByText(CONFIRM)
    studio.state.now = { state: 'added', botId: 'pip' }
    await view.again({ key: 'back' })
    await wait(ASK_EVERY_MS)
    expect(studio.sent('status').length).toBeGreaterThan(0)
    expect(sheet()).toBeNull()
    expect(reread).toHaveBeenCalled()
    expect(studio.sent('add')).toHaveLength(1)
  })

  it('stays closed once the person closed it, and is there when they open it again', async () => {
    const { begin, studio } = setup()
    const view = await begin()
    press(ADD)
    await screen.findByText(CONFIRM)
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }))
    expect(sheet()).toBeNull()
    await view.again({ key: 'back' })
    expect(sheet()).toBeNull()
    fireEvent.click(offered()!)
    expect(await screen.findByText(CONFIRM)).toBeVisible()
    await waitFor(() => expect(button(/^Pip/)).toBeDisabled())
    expect(studio.sent('add')).toHaveLength(1)
  })

  it('and what was filled in go when this person is another member', async () => {
    const { begin, group, studio } = setup()
    const view = await begin()
    group.myMemberId = 'sam'
    await view.again()
    expect(screen.queryByRole('switch', { name: '#design' })).toBeNull()
    expect(studio.sent('list').at(-1)).toEqual({ memberId: 'sam' })
  })
})

describe('a computer that is not in this Group', () => {
  it('has nothing to add, and is asked again at the next look', async () => {
    const { info, studio } = setup()
    studio.by.set('list', says('not_in_group'))
    const view = info()
    await screen.findByRole('button', { name: /^Notes/ })
    await wait()
    expect(studio.sent('list')).toEqual([{ memberId: 'jo' }])
    await view.again()
    expect(offered()).toBeNull()
    // It joined the Group, and Group info is opened anew.
    studio.by.delete('list')
    await view.again({ key: 'anew' })
    expect(offered()).toBeVisible()
  })

  it('is asked anew once this person is another member', async () => {
    const { info, group, studio } = setup()
    studio.by.set('list', says('not_in_group'))
    const view = info()
    await screen.findByRole('button', { name: /^Notes/ })
    await wait()
    studio.by.delete('list')
    group.myMemberId = 'sam'
    await view.again()
    expect(studio.sent('list')).toEqual([{ memberId: 'jo' }, { memberId: 'sam' }])
    expect(offered()).toBeVisible()
  })

  it('is not what one that can’t tell now is: the sheet says that, and tries again', async () => {
    const { info, studio } = setup()
    studio.by.set('list', says('not_available'))
    info()
    fireEvent.click(await screen.findByRole('button', { name: 'Add your bot' }))
    expect(await screen.findByText('Could not load your bots from Studio Mac.')).toBeVisible()
    studio.by.delete('list')
    press('Try again')
    expect(await screen.findByRole('button', { name: /^Pip/ })).toBeVisible()
  })

  it('says nothing of how an earlier add ended', async () => {
    const { begin, studio } = setup()
    await begin()
    press(ADD)
    expect(await screen.findByText(CONFIRM)).toBeVisible()
    studio.by.set('status', says('not_in_group'))
    await wait(ASK_EVERY_MS)
    expect(screen.queryByText(CONFIRM)).toBeNull()
    expect(safe.values.size).toBe(1)
    studio.by.delete('status')
    studio.state.now = { state: 'added', botId: 'pip' }
    await wait(ASK_EVERY_MS)
    await waitFor(() => expect(sheet()).toBeNull())
  })
})

describe('two computers', () => {
  it('are told apart by name, and only the one picked is asked for a bot', async () => {
    const { info, studio, ...sample } = setup()
    const laptop = computer(sample as unknown as ReturnType<typeof atlas>, 'Laptop', 'laptop')
    const view = info({ computers: [studio.connect(), laptop.connect()] })
    await screen.findByRole('button', { name: 'Add your bot' })
    await wait()
    press('Add your bot')
    expect(await screen.findByText('Which computer is your bot on?')).toBeVisible()
    // Whether it is in this Group, and no more.
    const looked = [{ call: 'list', params: { memberId: 'jo' } }]
    expect([studio.calls, laptop.calls]).toEqual([looked, looked])
    press('Laptop')
    fireEvent.click(await screen.findByRole('button', { name: /^Pip/ }))
    flip('#design')
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    // The one picked goes away: the other is not asked in its place.
    await view.again({ computers: [studio.connect(), laptop.away] })
    expect(screen.getByText('Laptop can’t be reached now. Nothing is sent, and what you filled in stays here.')).toBeVisible()
    expect(button(ADD)).toBeDisabled()
    await view.again({ computers: [studio.connect(), laptop.connect()] })
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    press(ADD)
    expect(await screen.findByText('Open Mousse on Laptop and confirm it there.')).toBeVisible()
    expect(studio.calls.filter(one => one.call !== 'list')).toEqual([])
  })

  it('are not asked about when one of them is not in this Group: it is left out', async () => {
    const { info, studio, ...sample } = setup()
    const laptop = computer(sample as unknown as ReturnType<typeof atlas>, 'Laptop', 'laptop')
    studio.by.set('list', says('not_in_group'))
    info({ computers: [studio.connect(), laptop.connect()] })
    fireEvent.click(await screen.findByRole('button', { name: 'Add your bot' }))
    expect(await screen.findByRole('heading', { name: 'Your bots on Laptop' })).toBeVisible()
    expect(screen.queryByText(/Studio Mac/)).toBeNull()
  })
})

describe('what the phone keeps of an add', () => {
  const record = (over: Partial<KeptAdd> = {}): KeptAdd => ({ opId: 'old', profileId: 'sample', nodeId: 'studio', groupId: 'atlas', memberId: 'jo', mousseBotId: 'm1', ...over })
  const saved = (...records: KeptAdd[]) => { for (const one of records) safe.values.set(one.opId, JSON.stringify(one)) }
  const keptIds = () => [...safe.values.keys()]
  /** The app is killed: nothing in memory is left, and no answer comes any more. */
  const kill = (view: { unmount(): void }) => { view.unmount(); forgetOwnerAdds() }
  const openSheet = async () => fireEvent.click(await screen.findByRole('button', { name: 'Add your bot' }))

  describe('Check status', () => {
    /** One press, or two at once: one question about that ID, and no add. */
    async function checks({ studio }: ReturnType<typeof setup>, presses = 1) {
      const asked = studio.sent('status').length, added = studio.sent('add').length, [opId] = keptIds()
      const check = button('Check status')
      for (let n = 0; n < presses; n++) fireEvent.click(check)
      await wait()
      expect(studio.sent('status').slice(asked)).toEqual([{ memberId: 'jo', opId }])
      expect(studio.sent('add')).toHaveLength(added)
      expect(keptIds()).toEqual([opId])
    }

    it('asks once after a lost answer, also pressed twice quickly', async () => {
      const sample = setup()
      await sample.begin()
      sample.studio.by.set('add', lost())
      sample.studio.by.set('status', () => ({ state: 'unknown' }))
      press(ADD)
      await screen.findByText(OPEN)
      await checks(sample)
      await checks(sample, 2)
    })

    it('asks once after the computer said that it is not known', async () => {
      const sample = setup()
      await sample.begin()
      sample.studio.state.now = { state: 'unknown' }
      press(ADD)
      await screen.findByText(OPEN)
      await checks(sample)
    })

    it('is there while a known step could not be asked about', async () => {
      const sample = setup()
      await sample.begin()
      press(ADD)
      await screen.findByText(CONFIRM)
      expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull()
      sample.studio.by.set('status', lost())
      await wait(ASK_EVERY_MS)
      expect(screen.getByText(CONFIRM)).toBeVisible()
      sample.studio.by.clear()
      await checks(sample)
      expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull()
    })

    it('is off while the computer is away, and asks once when it is back', async () => {
      const sample = setup()
      const { studio } = sample
      const view = await sample.begin()
      studio.by.set('add', lost())
      studio.by.set('status', () => ({ state: 'unknown' }))
      press(ADD)
      await screen.findByText(OPEN)
      await view.again({ computers: [studio.away] })
      expect(screen.getByText('Studio Mac can’t be reached now. Whether Pip was added isn’t known yet.')).toBeVisible()
      expect(button('Check status')).toBeDisabled()
      const before = studio.calls.length
      press('Check status')
      await wait(ASK_EVERY_MS)
      expect(studio.calls).toHaveLength(before)
      await view.again({ computers: [studio.connect()] })
      await checks(sample)
    })

    it('asks once after a restart', async () => {
      const sample = setup()
      saved(record())
      sample.studio.state.now = { state: 'unknown' }
      sample.info()
      await openSheet()
      await screen.findByText(OPEN)
      await wait()
      await checks(sample, 2)
      expect(sample.studio.sent('add')).toEqual([])
    })
  })

  it('is saved before anything goes out, and is only the way back', async () => {
    const { begin, studio } = setup()
    await begin()
    let before: string[] = []
    studio.by.set('add', () => { before = [...safe.values.values()]; return { state: 'confirm_on_computer' } })
    press(ADD)
    await screen.findByText(CONFIRM)
    expect(before.map(text => JSON.parse(text))).toEqual([record({ opId: studio.sent('add')[0]!.opId })])
  })

  it.each<[string, Partial<typeof safe>]>([['is refused', { fails: 'set' }], ['did not happen', { loses: true }], ['can’t be read back', { fails: 'get' }], ['can’t be looked through', { fails: 'keys' }]])('sends nothing when the saving %s', async (_what, broken) => {
    const { begin, studio } = setup()
    // One of another Group, so there is something to read.
    saved(record({ groupId: 'other' }))
    await begin()
    Object.assign(safe, broken)
    press(ADD)
    expect(await screen.findByText('This couldn’t be started. Nothing was sent.')).toBeVisible()
    await wait(ASK_EVERY_MS)
    expect(studio.sent('add')).toEqual([])
    expect(keptIds()).toEqual(['old'])
    // The next press is a new one.
    Object.assign(safe, { fails: undefined, loses: false })
    press(ADD)
    expect(await screen.findByText(CONFIRM)).toBeVisible()
  })

  it('is let go of when the computer stopped offering it before anything was sent', async () => {
    const { begin, studio } = setup()
    await begin()
    studio.state.version = 0
    press(ADD)
    expect(await screen.findByText('This couldn’t be started. Nothing was sent.')).toBeVisible()
    await wait()
    expect(studio.sent('add')).toEqual([])
    expect(keptIds()).toEqual([])
  })

  it('is not offered where it could not be kept safely', async () => {
    safe.isProtected = false
    const { info, studio } = setup()
    info()
    await screen.findByRole('button', { name: /^Notes/ })
    await wait()
    expect(offered()).toBeNull()
    expect(studio.calls).toEqual([])
  })

  it('outlives a crash after the ID was saved and before anything was sent, until the computer rules it out', async () => {
    const { begin, info, own, studio } = setup()
    own.bots.push({ mousseBotId: 'm3', name: 'Rex', about: '', joined: false })
    const view = await begin()
    // It is written. The phone reads it back, and the app dies there.
    const back = held<void>()
    safe.waits = back.promise
    press(ADD)
    await waitFor(() => expect(keptIds()).toHaveLength(1))
    expect(studio.sent('add')).toEqual([])
    kill(view)
    // What was running then does nothing more to the storage.
    safe.fails = 'remove'
    await act(async () => back.done())
    await wait()
    Object.assign(safe, { fails: undefined, waits: undefined })
    const [old] = keptIds()
    expect(old).toBeDefined()

    // The computer never saw it. That proves nothing, so it says no more than that it is not known.
    let ruledOut = false
    studio.by.set('status', ({ opId }) => (opId !== old ? { state: 'confirm_on_computer' } : ruledOut ? { state: 'refused', code: 'expired' } : { state: 'unknown' }))
    info()
    await screen.findByRole('button', { name: 'Add your bot' })
    await wait()
    // Without the sheet, and with nothing in the computer's list: each connection is asked once.
    expect(studio.sent('status')).toEqual([{ memberId: 'jo', opId: old }])
    expect(sheet()).toBeNull()
    await openSheet()
    expect(await screen.findByRole('button', { name: /^Pip/ })).toHaveTextContent('Not confirmed yet')
    await wait(15 * 60_000)
    expect(button(/^Pip/)).toBeDisabled()
    expect(screen.getByText(OPEN)).toBeVisible()
    // Only the question can be asked again: neither the add nor a way to drop it is offered.
    expect(within(screen.getByRole('region', { name: 'Adding Pip' })).getAllByRole('button').map(one => one.textContent)).toEqual(['Check status'])
    expect(keptIds()).toEqual([old])
    expect(studio.sent('add')).toEqual([])

    // Every other bot can be added meanwhile.
    press(/^Rex/)
    flip('#design')
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    press(ADD)
    expect(await screen.findByText(CONFIRM)).toBeVisible()
    expect(studio.sent('add')).toEqual([expect.objectContaining({ mousseBotId: 'm3' })])
    expect(keptIds()).toHaveLength(2)
    fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }))

    // Ruled out for good: a new look, and an add of its own.
    ruledOut = true
    await openSheet()
    expect(await screen.findByText(/^Nobody confirmed this on Studio Mac in time/)).toBeVisible()
    expect(keptIds()).not.toContain(old)
    await waitFor(() => expect(button(/^Pip/)).toBeEnabled())
    press(/^Pip/)
    expect(screen.getByRole('switch', { name: '#design' })).not.toBeChecked()
    flip('#design')
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    press(ADD)
    expect(await screen.findByText(CONFIRM)).toBeVisible()
    const again = studio.sent('add').at(-1)!
    expect(again).toMatchObject({ mousseBotId: 'm1' })
    expect(again.opId).not.toBe(old)
    expect(studio.sent('add')).toHaveLength(2)
  })

  it('is told again of a refusal that was lost on the way, and sends nothing for it', async () => {
    const { info, studio } = setup()
    saved(record())
    // Ruled out on the computer, and the answer that says so does not arrive.
    studio.by.set('status', lost())
    info()
    await openSheet()
    expect(await screen.findByText(OPEN)).toBeVisible()
    expect(keptIds()).toEqual(['old'])
    expect(button(/^Pip/)).toBeDisabled()
    studio.by.set('status', refused('expired'))
    await wait(ASK_EVERY_MS)
    expect(screen.getByText(/^Nobody confirmed this on Studio Mac in time/)).toBeVisible()
    expect(keptIds()).toEqual([])
    // It ended: nothing asks about it any more, and nothing goes by itself.
    const count = studio.sent('status').length
    await wait(ASK_EVERY_MS * 3)
    expect(studio.sent('status')).toHaveLength(count)
    expect(new Set(studio.sent('status').map(params => params.opId))).toEqual(new Set(['old']))
    expect(studio.sent('add')).toEqual([])
  })

  it('that was refused does not say that nothing was added while the bot is here', async () => {
    const { info, studio } = setup()
    saved(record())
    const good = await studio.connect().link!.list({ groupId: 'atlas', memberId: 'jo' })
    // Added on the computer itself, or by another phone, meanwhile.
    studio.by.set('status', refused('stale_revision'))
    studio.by.set('list', () => ({ ...structuredClone(good), bots: good.bots.map(bot => (bot.mousseBotId === 'm1' ? { ...bot, joined: true } : bot)) }))
    info()
    await openSheet()
    expect(await screen.findByText('Pip is in this Group already.')).toBeVisible()
    expect(screen.queryByText(/nothing was added/)).toBeNull()
    expect(button(/^Pip/)).toBeDisabled()
    expect(studio.sent('add')).toEqual([])
  })

  it('follows one whose add did arrive after all', async () => {
    const { info, reread, studio } = setup()
    saved(record())
    info()
    await openSheet()
    expect(await screen.findByText(CONFIRM)).toBeVisible()
    studio.state.now = { state: 'adding' }
    await wait(ASK_EVERY_MS)
    expect(screen.getByText('Adding…')).toBeVisible()
    expect(keptIds()).toEqual(['old'])
    expect(reread).not.toHaveBeenCalled()
    studio.state.now = { state: 'added', botId: 'pip' }
    await wait(ASK_EVERY_MS)
    expect(sheet()).toBeNull()
    expect(reread).toHaveBeenCalled()
    expect(keptIds()).toEqual([])
    expect(studio.sent('add')).toEqual([])
  })

  it.each<AddState & { botId?: string }>([{ state: 'confirm_on_computer' }, { state: 'unknown' }, { state: 'added', botId: 'pip' }])('is not brought back by a late answer to the add itself (%o)', async late => {
    const { begin, reread, studio } = setup()
    const view = await begin()
    const answer = held<unknown>()
    studio.by.set('add', () => answer.promise)
    press(ADD)
    await waitFor(() => expect(studio.sent('add')).toHaveLength(1))
    // Another connection: there the computer says that it ended.
    studio.by.set('status', refused('expired'))
    await view.again({ computers: [studio.connect()] })
    expect(await screen.findByText(/^Nobody confirmed this on Studio Mac in time/)).toBeVisible()
    await wait()
    expect(keptIds()).toEqual([])
    reread.mockClear()
    await act(async () => answer.done(late))
    await wait(ASK_EVERY_MS)
    expect(screen.getByText(/^Nobody confirmed this on Studio Mac in time/)).toBeVisible()
    expect(button('Look again')).toBeEnabled()
    expect(reread).not.toHaveBeenCalled()
    expect(keptIds()).toEqual([])
    expect(studio.sent('add')).toHaveLength(1)
  })

  it('is each phone’s own, also under the same ID', async () => {
    const { info, studio } = setup()
    // The computer tells them apart by the phone that asks. Here one phone is used after the other, each with its storage.
    const use = (kept: Map<string, string>) => { safe.values.clear(); for (const [id, text] of kept) safe.values.set(id, text) }
    saved(record({ opId: 'same' }))
    studio.by.set('status', () => ({ state: 'unknown' }))
    const first = info()
    await openSheet()
    expect(await screen.findByText(OPEN)).toBeVisible()
    kill(first)
    const firstPhone = new Map(safe.values)

    use(new Map([['same', JSON.stringify(record({ opId: 'same' }))]]))
    studio.by.set('status', refused('not_confirmed'))
    const second = info()
    await openSheet()
    expect(await screen.findByText('This wasn’t confirmed on Studio Mac, so nothing was added.')).toBeVisible()
    await wait()
    expect(keptIds()).toEqual([])
    kill(second)

    // The end of the one is not the end of the other.
    use(firstPhone)
    studio.by.set('status', () => ({ state: 'confirm_on_computer' }))
    info()
    await openSheet()
    expect(await screen.findByText(CONFIRM)).toBeVisible()
    expect(button(/^Pip/)).toBeDisabled()
    expect(keptIds()).toEqual(['same'])
    expect(studio.sent('add')).toEqual([])
  })

  it('finds the end of one that was sent before the app was killed', async () => {
    const { begin, info, reread, studio } = setup()
    const view = await begin()
    studio.by.set('add', () => new Promise(() => {}))
    press(ADD)
    await waitFor(() => expect(studio.sent('add')).toHaveLength(1))
    kill(view)
    studio.state.now = { state: 'added', botId: 'pip' }
    info()
    await waitFor(() => expect(keptIds()).toEqual([]))
    expect(reread).toHaveBeenCalled()
    expect(studio.sent('status').map(params => params.opId)).toEqual([studio.sent('add')[0]!.opId])
    expect(studio.sent('add')).toHaveLength(1)
  })

  it('is asked about again when the app was killed after `added` and before it was taken in', async () => {
    const { begin, info, reread, studio } = setup()
    const view = await begin()
    studio.by.set('add', () => ({ state: 'added', botId: 'pip' }))
    safe.fails = 'remove'
    press(ADD)
    await waitFor(() => expect(sheet()).toBeNull())
    expect(keptIds()).toHaveLength(1)
    kill(view)
    reread.mockClear()
    safe.fails = undefined
    studio.state.now = { state: 'added', botId: 'pip' }
    info()
    await waitFor(() => expect(keptIds()).toEqual([]))
    expect(reread).toHaveBeenCalled()
    expect(studio.sent('add')).toHaveLength(1)
  })

  it.each<[string, () => unknown]>([
    ['unknown', () => ({ state: 'unknown' })], ['a timeout', lost()], ['a refused call that names an end', refuse('expired')], ['no permission', lost('forbidden')], ['an answer that is none', () => ({ state: 'refused' })],
  ])('is not let go of for %s, but for a refusal with its proof', async (_what, answer) => {
    const { info, studio } = setup()
    saved(record())
    studio.by.set('status', answer)
    info()
    await openSheet()
    expect(await screen.findByText(OPEN)).toBeVisible()
    await wait(ASK_EVERY_MS * 3)
    expect(keptIds()).toEqual(['old'])
    expect(screen.getByText(OPEN)).toBeVisible()
    studio.by.set('status', refused('expired'))
    await wait(ASK_EVERY_MS)
    expect(screen.getByText(/^Nobody confirmed this on Studio Mac in time/)).toBeVisible()
    expect(keptIds()).toEqual([])
  })

  it('stays, too, when the add itself is turned away without an end', async () => {
    const { begin, studio } = setup()
    await begin()
    // As the computer turns it away: the code is the error's own.
    studio.by.set('add', lost('stale_revision'))
    studio.by.set('status', () => ({ state: 'unknown' }))
    press(ADD)
    expect(await screen.findByText(TURNED('the Group changed since this was chosen'))).toBeVisible()
    await wait(ASK_EVERY_MS)
    expect(keptIds()).toHaveLength(1)
  })

  it.each([
    ['there are too many', lost('limit'), 'too many requests wait there'], ['the Group changed meanwhile', lost('stale_revision'), 'the Group changed since this was chosen'],
    ['the bot is here already', lost('not_available'), 'this isn’t possible right now'],
  ])('stays when the add fails since %s, until its status says that it is ruled out', async (_why, fails, said) => {
    const { begin, studio } = setup()
    await begin()
    studio.by.set('add', fails)
    studio.by.set('status', () => ({ state: 'unknown' }))
    press(ADD)
    expect(await screen.findByText(TURNED(said))).toBeVisible()
    await wait(ASK_EVERY_MS)
    const [opId] = keptIds()
    expect(opId).toBeDefined()
    expect(screen.queryByRole('button', { name: ADD })).toBeNull()
    studio.by.set('status', refused('expired'))
    await wait(ASK_EVERY_MS)
    expect(keptIds()).toEqual([])
    expect(studio.sent('add').map(params => params.opId)).toEqual([opId])
  })

  it('stays when its ID is held with other choices: that says nothing of what may still be added', async () => {
    const { begin, studio } = setup()
    await begin()
    studio.by.set('add', lost('id_conflict'))
    studio.by.set('status', () => ({ state: 'unknown' }))
    press(ADD)
    expect(await screen.findByText(TURNED('another request has this ID'))).toBeVisible()
    await wait(ASK_EVERY_MS)
    expect(keptIds()).toHaveLength(1)
    expect(screen.queryByRole('button', { name: ADD })).toBeNull()
    expect(studio.sent('add')).toHaveLength(1)
  })

  it('belongs to the person: another neither sees nor asks about it, and it is there when the first returns', async () => {
    const { begin, session, studio } = setup()
    const view = await begin()
    press(ADD)
    await screen.findByText(CONFIRM)
    const { opId } = studio.sent('add')[0]!
    const as = async (profileId: string, sessionId: string) => {
      // As the list of Groups does with each change of the sign-in.
      act(() => forgetAdds())
      await view.again({ directory: { session: { ...session, profileId, sessionId }, sessionVersion: sessionId } })
      await wait(ASK_EVERY_MS)
    }
    await as('else', 's2')
    expect(screen.queryByText(CONFIRM)).toBeNull()
    expect(screen.queryByText(OPEN)).toBeNull()
    expect(studio.sent('status')).toEqual([])
    expect(keptIds()).toEqual([opId])
    // The same person, under a sign-in of its own.
    await as(session.profileId, 's3')
    expect(new Set(studio.sent('status').map(params => params.opId))).toEqual(new Set([opId]))
    expect(screen.getByText(CONFIRM)).toBeVisible()
    expect(studio.sent('add')).toHaveLength(1)
  })

  it('counts no answer that comes after the sign-in ended', async () => {
    const { begin, studio } = setup()
    await begin()
    const answer = held<unknown>()
    studio.by.set('add', () => answer.promise)
    press(ADD)
    await waitFor(() => expect(studio.sent('add')).toHaveLength(1))
    act(() => forgetAdds())
    await act(async () => answer.done({ state: 'added', botId: 'pip' }))
    await wait()
    expect(keptIds()).toHaveLength(1)
  })

  it('carries nothing but its ID over an access that was taken away and given back', async () => {
    const { begin, studio } = setup()
    const view = await begin()
    studio.by.set('add', lost())
    press(ADD)
    await screen.findByText(OPEN)
    const { opId } = studio.sent('add')[0]!
    await view.again({ computers: [] })
    expect(screen.queryByRole('switch', { name: '#design' })).toBeNull()
    studio.by.clear()
    studio.state.now = { state: 'unknown' }
    await view.again({ computers: [studio.connect({ grant: 1 })] })
    await wait(ASK_EVERY_MS)
    // None of the choices.
    expect(screen.queryByRole('switch', { name: '#design' })).toBeNull()
    expect(new Set(studio.sent('status').map(params => params.opId))).toEqual(new Set([opId]))
    expect(keptIds()).toEqual([opId])
    expect(studio.sent('add')).toHaveLength(1)
  })

  describe('from before Full access was taken away and given back', () => {
    const PAST = 'What became of an earlier request for Pip isn’t known.'
    /** The ways in which `earlier_access` can come. */
    const WAYS: [string, () => unknown][] = [
      ['thrown', lost('earlier_access')], ['as the reason of a conflict', refuse('earlier_access')],
      ['in an envelope', () => ({ ok: false, error: { code: 'earlier_access', message: 'asked under an earlier access' } })],
    ]
    const keptAs = (opId: string) => JSON.parse(safe.values.get(opId) ?? 'null') as KeptAdd | null
    /** What the computer lists as this phone's, and whether Pip is in the Group. */
    async function lists({ studio }: ReturnType<typeof setup>) {
      const good = await studio.connect().link!.list({ groupId: 'atlas', memberId: 'jo' })
      /** `part`: what makes it no whole list. */
      return ({ pending, joined = false, ...part }: { pending?: unknown; joined?: boolean; partial?: true; next?: string }) => studio.by.set('list', () => {
        const said = structuredClone(good)
        return { ...said, bots: said.bots.map(bot => (bot.mousseBotId === 'm1' ? { ...bot, joined } : bot)), pending, ...part }
      })
    }
    /** Not known, and nothing else: it waits, and no word tells how it ended. */
    function waiting({ studio, reread }: ReturnType<typeof setup>, opId: string) {
      expect(screen.getByText(OPEN)).toBeVisible()
      for (const words of [CONFIRM, 'Adding…', 'Pip was added.', /nothing was added/i, 'Pip is in this Group already.', PAST]) expect(screen.queryByText(words)).toBeNull()
      expect(button('Check status')).toBeEnabled()
      expect(screen.queryByRole('button', { name: ADD })).toBeNull()
      expect(keptAs(opId)).toMatchObject({ opId, mousseBotId: 'm1' })
      expect(keptAs(opId)!.aside).toBeUndefined()
      expect(studio.sent('add').length).toBeLessThanOrEqual(1)
      expect(reread).not.toHaveBeenCalled()
    }
    /** Kept, in the way of nothing, and with no word of how it ended. */
    async function putAside({ reread }: ReturnType<typeof setup>, opId: string) {
      expect(await screen.findByText(PAST)).toBeVisible()
      for (const words of [OPEN, CONFIRM, 'Pip was added.', /nothing was added/i, 'Pip is in this Group already.']) expect(screen.queryByText(words)).toBeNull()
      expect(keptAs(opId)).toMatchObject({ opId, mousseBotId: 'm1', aside: true })
      expect(reread).not.toHaveBeenCalled()
    }
    /** Pip, looked at and chosen anew. */
    async function addAnew({ studio }: ReturnType<typeof setup>, old: string) {
      const before = studio.sent('add').length
      await waitFor(() => expect(button(/^Pip/)).toBeEnabled())
      press(/^Pip/)
      expect(screen.getByRole('switch', { name: '#design' })).not.toBeChecked()
      flip('#design')
      await waitFor(() => expect(button(ADD)).toBeEnabled())
      studio.by.delete('add')
      press(ADD)
      await waitFor(() => expect(studio.sent('add')).toHaveLength(before + 1))
      const { opId } = studio.sent('add').at(-1)!
      expect(opId).not.toBe(old)
      return opId as string
    }

    it.each(WAYS)('it is set aside once a later list names what is pending without it, and another begins anew (%s)', async (_way, answer) => {
      const all = setup()
      const { begin, studio } = all
      const list = await lists(all)
      await begin()
      press(ADD)
      await screen.findByText(CONFIRM)
      const [old] = keptIds()
      // The phone itself saw nothing of it: the same connection, as far as it can tell.
      studio.by.set('status', ({ opId }) => (opId === old ? answer() : { state: 'confirm_on_computer' }))
      list({ pending: [] })
      await wait(ASK_EVERY_MS)
      await putAside(all, old!)
      // Nothing that was filled in is one press away.
      expect(screen.queryByRole('button', { name: ADD })).toBeNull()
      const next = await addAnew(all, old!)
      expect(await screen.findByText(CONFIRM)).toBeVisible()
      expect(keptIds()).toEqual([old, next])
      expect(keptAs(next)!.aside).toBeUndefined()
      expect(studio.sent('add')).toHaveLength(2)
    })

    it.each<[string, () => unknown, { pending?: unknown; partial?: true; next?: string }, broken?: true]>([
      ['its status is not known', () => ({ state: 'unknown' }), { pending: [] }],
      ['its status times out', lost(), { pending: [] }],
      ['the phone may not ask', lost('forbidden'), { pending: [] }],
      ['it is only not available', lost('not_available'), { pending: [] }],
      ['it is only not available, as the reason of a conflict', refuse('not_available'), { pending: [] }],
      ['the call was closed', lost('revoked'), { pending: [] }],
      ['the computer lacks the call', lost('unknown_method'), { pending: [] }],
      ['the list fails', lost('earlier_access'), { pending: [] }, true],
      ['the list does not say what is pending', lost('earlier_access'), {}],
      ['the list says it in no way it could', lost('earlier_access'), { pending: null }],
      ['the list is only a part', lost('earlier_access'), { pending: [], partial: true }],
      ['the list goes on', lost('earlier_access'), { pending: [], next: 'more' }],
      ['the list still names it', lost('earlier_access'), { pending: [{ opId: 'old', mousseBotId: 'm1' }] }],
    ])('it waits on while %s', async (_what, status, said, broken) => {
      const all = setup()
      const { info, studio } = all
      const list = await lists(all)
      saved(record())
      studio.by.set('status', () => ({ state: 'unknown' }))
      list({ pending: [] })
      info()
      await openSheet()
      await screen.findByText(OPEN)
      if (broken) studio.by.set('list', lost())
      else list(said)
      studio.by.set('status', status)
      await wait(ASK_EVERY_MS * 3)
      waiting(all, 'old')
      expect(button(/^Pip/)).toBeDisabled()
      // Once both say so, it is.
      studio.by.set('status', lost('earlier_access'))
      list({ pending: [] })
      await wait(ASK_EVERY_MS)
      await putAside(all, 'old')
    })

    it('what the computer said last no longer shows after `not_available`, and comes back with its next word', async () => {
      const all = setup()
      const { begin, studio } = all
      const list = await lists(all)
      list({ pending: [] })
      await begin()
      press(ADD)
      await screen.findByText(CONFIRM)
      const [opId] = keptIds()
      studio.by.set('status', lost('not_available'))
      await wait(ASK_EVERY_MS * 3)
      waiting(all, opId!)
      studio.by.set('status', () => ({ state: 'adding' }))
      await wait(ASK_EVERY_MS)
      expect(screen.getByText('Adding…')).toBeVisible()
    })

    it('is not set aside when the add itself fails so: that is said of a status alone', async () => {
      const all = setup()
      const { begin, studio } = all
      const list = await lists(all)
      list({ pending: [] })
      studio.by.set('add', lost('earlier_access'))
      studio.by.set('status', () => ({ state: 'unknown' }))
      await begin()
      press(ADD)
      await screen.findByText(OPEN)
      await wait(ASK_EVERY_MS)
      waiting(all, keptIds()[0]!)
    })

    it('it waits on while that cannot be saved', async () => {
      const all = setup()
      const list = await lists(all)
      saved(record())
      all.studio.by.set('status', () => ({ state: 'unknown' }))
      list({ pending: [] })
      all.info()
      await openSheet()
      await screen.findByText(OPEN)
      safe.fails = 'set'
      all.studio.by.set('status', lost('earlier_access'))
      await wait(ASK_EVERY_MS)
      waiting(all, 'old')
      safe.fails = undefined
      await wait(ASK_EVERY_MS)
      await putAside(all, 'old')
    })

    it('a list read before counts for nothing when the computer knows it again meanwhile', async () => {
      const all = setup()
      const { info, studio } = all
      const list = await lists(all)
      saved(record())
      studio.by.set('status', () => ({ state: 'unknown' }))
      list({ pending: [] })
      info()
      await openSheet()
      await screen.findByText(OPEN)
      const answer = studio.by.get('list')!({}), slow = held<unknown>()
      studio.by.set('list', () => slow.promise)
      studio.by.set('status', lost('earlier_access'))
      await wait(ASK_EVERY_MS)
      studio.by.set('status', () => ({ state: 'confirm_on_computer' }))
      await wait(ASK_EVERY_MS)
      await act(async () => slow.done(answer))
      await wait()
      expect(screen.getByText(CONFIRM)).toBeVisible()
      expect(keptAs('old')!.aside).toBeUndefined()
    })

    it('three set aside stay so and a new one goes, also after restarts and when one is added late', async () => {
      const all = setup()
      const { info, studio } = all
      const list = await lists(all)
      saved(record(), record({ opId: 'b', mousseBotId: 'm8' }), record({ opId: 'c', mousseBotId: 'm9' }))
      const old = ['old', 'b', 'c']
      studio.by.set('status', ({ opId }) => (old.includes(opId as string) ? lost('earlier_access')() : { state: 'confirm_on_computer' }))
      list({ pending: [] })
      const first = info()
      await wait()
      await waitFor(() => expect(old.map(opId => keptAs(opId)!.aside)).toEqual([true, true, true]))
      await openSheet()
      await putAside(all, 'old')
      const next = await addAnew(all, 'old')
      expect(await screen.findByText(CONFIRM)).toBeVisible()
      kill(first)

      // The first one is committed only now. The list says that the bot is here, as it says to any phone, and no more.
      list({ pending: [], joined: true })
      studio.calls.length = 0
      const second = info()
      await openSheet()
      expect(await screen.findByRole('button', { name: /^Pip/ })).toBeDisabled()
      await wait(ASK_EVERY_MS)
      // Each was asked about once more, and none was sent.
      for (const opId of old) expect(studio.sent('status').filter(params => params.opId === opId)).toHaveLength(1)
      expect(studio.sent('add')).toEqual([])
      expect(old.map(opId => keptAs(opId)!.aside)).toEqual([true, true, true])
      expect(keptAs(next)!.aside).toBeUndefined()
      expect(all.reread).not.toHaveBeenCalled()
      kill(second)
    })

    it.each<[string, () => unknown]>([['unknown', () => ({ state: 'unknown' })], ['a timeout', lost()], ['not_available', lost('not_available')], ['earlier_access', lost('earlier_access')]])('one set aside stays so after a restart for %s', async (_what, status) => {
      const all = setup()
      const list = await lists(all)
      saved(record({ aside: true }))
      all.studio.by.set('status', status)
      list({ pending: [] })
      all.info()
      await openSheet()
      await putAside(all, 'old')
      await wait(ASK_EVERY_MS * 3)
      await putAside(all, 'old')
      expect(all.studio.sent('status')).toHaveLength(1)
      expect(button(/^Pip/)).toBeEnabled()
    })

    it.each<[string, () => unknown, Pending[]]>([
      ['its status', () => ({ state: 'confirm_on_computer' }), []],
      ['the list', () => ({ state: 'unknown' }), [{ opId: 'old', mousseBotId: 'm1' }]],
    ])('one set aside waits again when %s says that it does', async (_what, status, pending) => {
      const all = setup()
      const list = await lists(all)
      saved(record({ aside: true }))
      all.studio.by.set('status', status)
      list({ pending })
      all.info()
      await openSheet()
      await waitFor(() => expect(button(/^Pip/)).toBeDisabled())
      expect(await screen.findByText(pending.length ? OPEN : CONFIRM)).toBeVisible()
      expect(screen.queryByText(PAST)).toBeNull()
      await waitFor(() => expect(keptAs('old')!.aside).toBeUndefined())
      expect(all.studio.sent('add')).toEqual([])
    })

    it('a new pairing carries over no yes: not the choices, not the ID, and not an answer to the pairing before', async () => {
      const all = setup()
      const { begin, studio } = all
      const list = await lists(all)
      list({ pending: [] })
      const late = held<unknown>()
      studio.by.set('add', () => late.promise)
      const view = await begin()
      press(ADD)
      await waitFor(() => expect(studio.sent('add')).toHaveLength(1))
      const old = studio.sent('add')[0]!.opId as string
      // Removed and paired again. The computer never said that Full access was over.
      await view.again({ computers: [] })
      studio.by.set('status', lost('earlier_access'))
      await view.again({ computers: [studio.connect({ grant: 1 })] })
      if (!sheet()) await openSheet()
      await putAside(all, old)
      await act(async () => late.done({ state: 'added', botId: 'pip' }))
      await wait(ASK_EVERY_MS)
      await putAside(all, old)
      expect(screen.queryByRole('switch', { name: '#design' })).toBeNull()
      expect(studio.sent('add')).toHaveLength(1)
      studio.by.set('status', ({ opId }) => (opId === old ? lost('earlier_access')() : { state: 'confirm_on_computer' }))
      await addAnew(all, old)
      expect(keptAs(old)!.aside).toBe(true)
    })

    it('the old request wins after it was set aside: the new one ends without a bot, and nothing is told of the old one', async () => {
      const all = setup()
      const { info, studio } = all
      const list = await lists(all)
      saved(record())
      let now: unknown = { state: 'confirm_on_computer' }
      studio.by.set('status', ({ opId }) => (opId === 'old' ? lost('earlier_access')() : now))
      list({ pending: [] })
      info()
      await openSheet()
      await putAside(all, 'old')
      const next = await addAnew(all, 'old')
      expect(await screen.findByText(CONFIRM)).toBeVisible()
      // The computer finishes the old one. Only one can have the bot.
      list({ pending: [], joined: true })
      now = { state: 'refused', code: 'stale_revision' }
      await wait(ASK_EVERY_MS)
      expect(await screen.findByText('Pip is in this Group already.')).toBeVisible()
      expect(screen.queryByText('Pip was added.')).toBeNull()
      expect(button(/^Pip/)).toBeDisabled()
      expect(keptAs('old')!.aside).toBe(true)
      expect(keptAs(next)).toBeNull()
      expect(studio.sent('add')).toHaveLength(1)
    })

    it('one set aside that surfaces again takes no place from a new one of the same bot', async () => {
      const all = setup()
      const { info, studio } = all
      const list = await lists(all)
      saved(record({ aside: true }), record({ opId: 'new' }))
      studio.by.set('status', ({ opId }) => ({ state: opId === 'new' ? 'confirm_on_computer' : 'adding' }))
      list({ pending: [{ opId: 'new', mousseBotId: 'm1' }] })
      info()
      await openSheet()
      expect(await screen.findByText(CONFIRM)).toBeVisible()
      await wait(ASK_EVERY_MS)
      expect(screen.getByText(CONFIRM)).toBeVisible()
      expect([keptAs('old')!.aside, keptAs('new')!.aside]).toEqual([true, undefined])
      expect(studio.sent('add')).toEqual([])
    })

    it('all of that computer are set aside at once when it says that Full access is over', async () => {
      const all = setup()
      const { begin, studio } = all
      const list = await lists(all)
      list({ pending: [] })
      saved(record({ opId: 'far', nodeId: 'laptop', mousseBotId: 'm9' }))
      const late = held<unknown>()
      studio.by.set('add', () => late.promise)
      const view = await begin()
      press(ADD)
      await waitFor(() => expect(studio.sent('add')).toHaveLength(1))
      const opId = studio.sent('add')[0]!.opId as string
      await view.again({ computers: [], lost: ['studio'] })
      expect(keptAs(opId)!.aside).toBe(true)
      expect(keptAs('far')!.aside).toBeUndefined()
      // The answer to it comes all the same.
      await act(async () => late.done({ state: 'added', botId: 'pip' }))
      expect(keptAs(opId)!.aside).toBe(true)
      studio.by.set('status', () => ({ state: 'unknown' }))
      await view.again({ computers: [studio.connect({ grant: 1 })], lost: [] })
      if (!sheet()) await openSheet()
      await putAside(all, opId)
      await addAnew(all, opId)
    })

    it.each<[ComputerView['access'], boolean]>([
      [undefined, false], [MINE, false], [{ level: 'full', isMe: false }, false],
      [accessOf({ level: 'read' }), true], [accessOf({ level: 'off' }), true], [{ level: 'read', isMe: true }, true],
    ])('only the computer’s own word is one that it is over (%o)', (access, over) => {
      expect(lostFullAccess({ nodeId: 'studio', link: 'open', listsState: 'live', ...(access ? { access } : {}) })).toBe(over)
      // Removed, or out of reach, says it only with that.
      expect(lostFullAccess({ nodeId: 'studio', link: 'removed', listsState: 'loading', ...(access ? { access } : {}) })).toBe(over)
    })
  })

  it('has no most for a computer: past the old three, one more is sent and none is dropped', async () => {
    const { begin, studio } = setup()
    const waiting = Array.from({ length: 12 }, (_, n) => record({ opId: `w${n}`, groupId: `g${n}` }))
    saved(...waiting, record({ opId: 'd', nodeId: 'laptop' }), record({ opId: 'e', profileId: 'else' }))
    studio.state.now = { state: 'unknown' }
    await begin()
    press(ADD)
    await waitFor(() => expect(studio.sent('add')).toHaveLength(1))
    const sent = studio.sent('add')[0]!.opId as string
    expect(screen.queryByText(/asked for \d+ bots already/)).toBeNull()
    expect(keptIds().sort()).toEqual([...waiting.map(one => one.opId), 'd', 'e', sent].sort())
    // Each of the twelve is asked about, and none of another computer or person.
    const asked = new Set(studio.sent('status').map(params => params.opId))
    expect(waiting.filter(one => !asked.has(one.opId))).toEqual([])
    expect([asked.has('d'), asked.has('e')]).toEqual([false, false])
  })
})

describe('a list as the computer makes it', () => {
  /** The Group's own IDs here are the sample's: for the computer's rules they stand for IDs of their real form. */
  const REAL: Record<string, string> = { atlas: 'a0', d: 'd0', jo: 'b0', sam: 'c0', lee: 'e0', kim: 'f0', design: '90' }
  const real = (value: unknown) => JSON.parse(JSON.stringify(value), (_key, v: unknown) => (typeof v === 'string' && REAL[v] ? REAL[v]!.padEnd(32, '1') : v)) as unknown
  function fromComputer(over?: Parameters<typeof phoneListAnswer>[1]) {
    const all = setup()
    const place = () => ({ memberId: 'jo', groupOwner: 'lee', rolesVersion: all.roles.version, roles: all.roles.roles })
    all.studio.by.set('list', () => phoneListAnswer(place(), over))
    // The sample's own computer would compare it with the sample's list.
    all.studio.by.set('add', () => all.studio.state.now)
    return { ...all, place }
  }

  it('is taken as it is, from “Add your bot” to the add that goes, which the computer’s rules take', async () => {
    const { begin, studio } = fromComputer()
    await begin()
    fireEvent.click(button(/^See when I’m free/))
    flip(/^Work/)
    flip('@Design')
    press('Done')
    await waitFor(() => expect(button(ADD)).toBeEnabled())
    press(ADD)
    expect(await screen.findByText(CONFIRM)).toBeVisible()
    const [sent] = studio.sent('add')
    expect(sent).toMatchObject({ channelId: 'd', memberId: 'jo', mousseBotId: BOT.pip, snapshotId: SNAPSHOT, about: '', skills: [], privateAnswers: [] })
    const busy = (sent!.abilities as { abilityId: string }[]).find(one => one.abilityId === 'free_busy')
    // One tool digest for each calendar chosen, exactly as listed.
    expect(busy).toEqual({ abilityId: 'free_busy', version: 1, to: [{ kind: 'role', roleId: 'design' }], scope: [CALENDAR.work], tools: [{ id: CALENDAR.work, digest: TOOL.work }] })
    expect(validPhoneAdd(real(sent))).toBeUndefined()
    // The check itself turns away what the computer would.
    expect(validPhoneAdd(real({ ...sent, rolesVersion: 3 }))).toBe('unexpected field rolesVersion')
    expect(validPhoneAdd(real({ ...sent, abilities: [{ ...busy, tools: [] }] }))).toBe('invalid abilities')
    expect(validPhoneAdd(real({ ...sent, snapshotId: 'short' }))).toBe('invalid snapshotId')
  })

  it.each<[string, (sample: ReturnType<typeof fromComputer>) => void, boolean]>([
    ['another snapshot', ({ studio, place }) => studio.by.set('list', () => phoneListAnswer(place(), { snapshotId: 'f'.repeat(64) })), true],
    ['other roles', ({ studio, place, roles }) => { roles.version = 4; studio.by.set('list', () => phoneListAnswer(place())) }, true],
    ['a calendar whose tool changed', ({ studio, place }) => studio.by.set('list', () => phoneListAnswer(place(), { snapshotId: 'e'.repeat(64), workTool: 'b'.repeat(64) })), true],
    ['the bot gone', ({ studio, place }) => studio.by.set('list', () => phoneListAnswer(place(), { bots: [{ mousseBotId: BOT.notes, name: 'Notes', joined: true }] })), false],
    ['the bot joined', ({ studio, place }) => studio.by.set('list', () => phoneListAnswer(place(), { bots: [{ mousseBotId: BOT.pip, name: 'Pip', joined: true }] })), false],
  ])('read again with %s: nothing is sent', async (_what, change, looks) => {
    const sample = fromComputer()
    const view = await sample.begin()
    change(sample)
    await view.again()
    await wait()
    if (looks) expect(await screen.findByText(MOVED)).toBeVisible()
    expect(screen.queryByRole('button', { name: ADD })).toBeNull()
    await wait(ASK_EVERY_MS)
    expect(sample.studio.sent('add')).toEqual([])
  })
})
