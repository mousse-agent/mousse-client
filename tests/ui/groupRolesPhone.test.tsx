import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { GroupInfo, Session } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { nativeGroups } from '../../src/ui/groups/native'
import { useGroups } from '../../src/ui/groups/useGroups'

/**
 * Roles and who may ask a Group bot, all the way from a tap to the phone's client and back: the app's own list, bridge
 * and screens. Only the client under them is played, with the JSON its authors gave (mousse-spaces, stage 3).
 */
const engine = vi.hoisted(() => ({ methods: [] as string[] | undefined, asked: [] as { method: string; input: Record<string, any> }[], answer: (_m: string, _i: any): any => undefined, listeners: {} as Record<string, (event: any) => void> }))
vi.mock('@capacitor/core', async original => ({
  ...await original<typeof import('@capacitor/core')>(),
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'android' },
  registerPlugin: () => ({
    hostedSession: async () => ({ profileId: 'p', sessionId: 'linked', pending: null, audienceV1: true, ...(engine.methods ? { permissionMethods: engine.methods } : {}) }),
    hostedRequest: async ({ method, inputJson }: { method: string; inputJson: string }) => {
      const input = JSON.parse(inputJson)
      engine.asked.push({ method, input })
      return engine.answer(method, input)
    },
    hostedWatch: async (input: Record<string, any>) => { engine.asked.push({ method: 'watch', input }); return {} }, hostedUnwatch: async () => {}, removeAllListeners: async () => {},
    addListener: async (name: string, listener: (event: any) => void) => { engine.listeners[name] = listener; return { remove: async () => {} } },
  }),
}))

const app = vi.hoisted(() => ({ listeners: [] as ((state: { isActive: boolean }) => void)[] }))
vi.mock('@capacitor/app', () => ({ App: {
  addListener: async (name: string, listener: (state: { isActive: boolean }) => void) => {
    if (name === 'appStateChange') app.listeners.push(listener)
    return { remove: async () => {} }
  },
} }))

const STAGE3 = ['groups.features', 'groups.roles.list', 'groups.roles.save', 'groups.roles.remove', 'groups.rights.read', 'groups.rights.save']
let club: ReturnType<typeof setup>
function setup() {
  const group: GroupInfo = {
    groupId: 'club', name: 'Club', revision: '42', myMemberId: 'jo', role: 'owner', membersCanAddChannels: true, membersCanInvite: true, retentionDays: 30,
    members: [{ memberId: 'jo', name: 'Jo', role: 'owner' }, { memberId: 'sam', name: 'Sam', role: 'member' }, { memberId: 'kim', name: 'Kim', role: 'member' }],
    bots: [{ botId: 'scout', name: 'Scout', ownerMemberId: 'sam', online: true }],
    channels: [{ channelId: 'g', name: 'general', isGeneral: true, unread: 0 }],
  }
  const state = {
    group, offered: STAGE3.slice(1), roles: [{ roleId: 'fin', name: 'Finance', memberIds: ['jo'] }], to: [] as unknown[], set: false, canEdit: true, mayAsk: false, leak: [] as unknown[],
    extra: [] as unknown[], fail: undefined as string | undefined, done: new Map<string, string>(),
  }
  const next = () => { group.revision = String(Number(group.revision) + 1) }
  const roles = () => ({ groupId: 'club', version: Number(group.revision), canEdit: state.canEdit, roles: structuredClone(state.roles) })
  /** Whoever may not change it is told whether they may ask, never who may. */
  const rights = () => ({ groupId: 'club', botId: 'scout', version: Number(group.revision), personal: false, set: state.set, groupOwner: 'jo', canEdit: state.canEdit,
    abilities: [...(state.canEdit || !state.set || state.mayAsk ? [{ abilityId: 'answer', kind: 'answer', version: 1, to: state.canEdit ? structuredClone(state.to) : state.leak }] : []), ...state.extra] })
  const refuse = (code: string): never => { throw { code } }
  /** As the client: the same change again is one change, another under its ID is refused, and an old version changes nothing. */
  function change(input: { opId: string; expectedVersion: number }, make: () => void, answer: () => unknown) {
    const { opId, ...rest } = input, same = JSON.stringify(rest)
    if (state.done.has(opId)) return state.done.get(opId) === same ? answer() : refuse('id_conflict')
    if (input.expectedVersion !== Number(group.revision)) return refuse('stale_revision')
    make()
    next()
    state.done.set(opId, same)
    if (state.fail) refuse(state.fail)
    return answer()
  }
  engine.answer = (method, input) => {
    switch (method) {
      case 'groups.list': return { groups: [structuredClone(group)] }
      case 'groups.info': return structuredClone(group)
      case 'groups.features': return { methods: [...state.offered] }
      case 'groups.roles.list': return roles()
      case 'groups.rights.read': return rights()
      case 'groups.roles.save': return change(input, () => { state.roles = [...state.roles.filter(r => r.roleId !== input.roleId), { roleId: input.roleId ?? 'new', name: input.name, memberIds: input.memberIds }] }, roles)
      case 'groups.roles.remove': return change(input, () => { state.roles = state.roles.filter(r => r.roleId !== input.roleId) }, roles)
      case 'groups.rights.save': return change(input, () => { state.to = input.abilities[0].to; state.set = true }, rights)
      case 'groups.pending.list': return { groupId: 'club', requests: [] }
      case 'groups.devices': return { groupId: 'club', devices: [] }
      default: return refuse('unsupported')
    }
  }
  return { group, state, next }
}
beforeEach(() => {
  app.listeners = []
  Object.assign(engine, { methods: STAGE3, asked: [], listeners: {} })
  club = setup()
})
afterEach(() => { cleanup(); localStorage.clear(); forgetUnconfirmedSends() })

function App() {
  const directory = useGroups(true, nativeGroups(true)!)
  return directory ? <GroupsTree directory={directory} /> : null
}
async function info() {
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: /^Group info for Club/ }, { timeout: 4000 }))
  await screen.findByText('Members can add channels')
}
const sent = (method: string) => engine.asked.filter(call => call.method === method).map(call => call.input)
const tell = (event: object) => act(async () => engine.listeners['groups.changed']!({ groupId: 'club', ...event }))
const scout = async () => fireEvent.click(await within(await screen.findByRole('region', { name: 'What bots can do' })).findByRole('button', { name: /^Scout/ }))
const answerLine = () => within(screen.getByRole('region', { name: 'Who can use it' })).getByRole('button', { name: /^Answer questions/ })

describe('roles and Group bot rights on a hosted Group', () => {
  it('makes a role, gives it a bot, and reads back what the Group kept', async () => {
    await info()
    fireEvent.click(await screen.findByRole('button', { name: 'Add role' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Design' } })
    fireEvent.click(screen.getByRole('switch', { name: /^Kim/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('button', { name: /@Design/ })).toHaveTextContent('Kim')
    expect(sent('groups.roles.save')).toEqual([{ groupId: 'club', opId: expect.any(String), expectedVersion: 42, name: 'Design', memberIds: ['kim'] }])

    // The Group moved on with that change, and its watch says so.
    await tell({ reason: 'revision', revision: club.group.revision })
    await scout()
    await screen.findByRole('region', { name: 'Who can use it' })
    fireEvent.click(answerLine())
    fireEvent.click(screen.getByRole('switch', { name: '@Design' }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(answerLine()).toHaveTextContent('Design'))
    expect(sent('groups.rights.save')).toEqual([expect.objectContaining({ groupId: 'club', botId: 'scout', expectedVersion: 43, about: '', skills: [],
      abilities: [{ abilityId: 'answer', version: 1, to: [{ kind: 'role', roleId: 'new' }] }] })])
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull())
  })

  it('gives a right that was never set to nobody, whatever list is sent along, until somebody is chosen', async () => {
    // A client from before: the bot's computer had its own list.
    club.state.to = [{ kind: 'everyone' }]
    await info()
    await scout()
    expect(await screen.findByText('Nobody yet')).toBeVisible()
    expect(answerLine()).not.toHaveTextContent('Everyone')
    // Only who holds it is kept, so only that is offered.
    expect(screen.queryByRole('region', { name: 'What it can help with' })).toBeNull()
    fireEvent.click(answerLine())
    fireEvent.click(screen.getByRole('switch', { name: /^Kim/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull())
    expect(answerLine()).toHaveTextContent('Kim')
    expect(sent('groups.rights.save')[0]!.abilities).toEqual([{ abilityId: 'answer', version: 1, to: [{ kind: 'person', memberId: 'kim' }] }])
  })

  it('hides what a person could do at once when their rights may have changed, and keeps what they were writing', async () => {
    await info()
    await scout()
    await screen.findByText('Nobody yet')
    fireEvent.click(answerLine())
    fireEvent.click(screen.getByRole('switch', { name: /^Kim/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    const answer = engine.answer
    let go = () => {}
    const held = new Promise<void>(resolve => { go = resolve })
    engine.answer = (m, i) => (m === 'groups.features' ? held.then(() => answer(m, i)) : answer(m, i))
    await tell({ watchId: 'w1', reason: 'permissions', what: 'rights' })
    expect(screen.queryByRole('region', { name: 'Who can use it' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByText('@Finance')).toBeNull()
    go()
    expect(await screen.findByRole('button', { name: 'Save' })).toBeEnabled()
    expect(answerLine()).toHaveTextContent('Kim')
    expect(sent('groups.rights.save')).toEqual([])
  })

  it('makes one change of a lost answer and its retry', async () => {
    await info()
    fireEvent.click(await screen.findByRole('button', { name: /@Finance/ }))
    fireEvent.click(screen.getByRole('switch', { name: /^Sam/ }))
    club.state.fail = 'timeout'
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('No confirmation yet. Try again to finish it.')).toBeVisible()
    club.state.fail = undefined
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '@Finance' })).toBeNull())
    const [first, again] = sent('groups.roles.save')
    expect(again).toEqual(first)
    expect(club.group.revision).toBe('43')
  })

  it('does the same for a new role and a bot’s right, and once only', async () => {
    await info()
    fireEvent.click(await screen.findByRole('button', { name: 'Add role' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Design' } })
    club.state.fail = 'timeout'
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('No confirmation yet. Try again to finish it.')
    // The role is there by now, under the name being saved: that is this change, not another.
    await tell({ reason: 'revision', revision: club.group.revision })
    await waitFor(() => expect(screen.getAllByText('@Design').length).toBeGreaterThan(0))
    expect(screen.queryByText('There is a role with that name.')).toBeNull()
    club.state.fail = undefined
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New role' })).toBeNull())
    expect(club.state.roles.filter(role => role.name === 'Design')).toHaveLength(1)

    await scout()
    fireEvent.click(await within(await screen.findByRole('region', { name: 'Who can use it' })).findByRole('button', { name: /^Answer questions/ }))
    fireEvent.click(screen.getByRole('switch', { name: 'Everyone in the Group' }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    club.state.fail = 'timeout'
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('No confirmation yet. Try again to finish it.')
    expect(screen.queryByText('Someone else changed this. Nothing was saved.')).toBeNull()
    club.state.fail = undefined
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull())
    expect(answerLine()).toHaveTextContent('Everyone')
    expect(new Set(sent('groups.rights.save').map(input => input.opId)).size).toBe(1)
  })

  it('writes nothing over what somebody else changed, and keeps what was being written', async () => {
    await info()
    fireEvent.click(await screen.findByRole('button', { name: /@Finance/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Money' } })
    club.state.roles[0]!.memberIds = ['jo', 'kim']
    club.next()
    await tell({ reason: 'permissions', what: 'roles' })
    expect(await screen.findByText(/Someone else changed this. Nothing was saved./)).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Money')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(sent('groups.roles.save')).toEqual([])
  })

  it('only shows roles and rights to somebody who may no longer change them', async () => {
    await info()
    await screen.findByRole('button', { name: 'Add role' })
    club.state.canEdit = false
    club.state.offered = ['groups.roles.list', 'groups.rights.read']
    club.next()
    await tell({ reason: 'revision', revision: club.group.revision })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add role' })).toBeNull())
    expect(screen.getByText('@Finance')).toBeVisible()
    await scout()
    const mine = await screen.findByRole('region', { name: 'What you can use' })
    // Never set: nobody can use it, though this client still names the ability.
    expect(mine).toHaveTextContent('Nothing of this bot is open to you here.')
    expect(mine).not.toHaveTextContent('Answer questions')
    const again = async (change: object) => { Object.assign(club.state, change); club.next(); await tell({ reason: 'revision', revision: club.group.revision }) }
    await again({ set: true })
    expect(await screen.findByText('Nothing of this bot is open to you here.')).toBeVisible()
    await again({ mayAsk: true })
    expect(await screen.findByText('Answer a mention in the channel.')).toBeVisible()
    // An answer that says who else may is no answer: nothing of it shows.
    await again({ leak: [{ kind: 'person', memberId: 'kim' }] })
    await waitFor(() => expect(screen.queryByText('Answer a mention in the channel.')).toBeNull())
    expect(screen.getByRole('dialog', { name: 'Scout' }).textContent).not.toContain('Kim')
  })

  it('says so when the person does not confirm it, and changes nothing', async () => {
    await info()
    fireEvent.click(await screen.findByRole('button', { name: /@Finance/ }))
    fireEvent.click(screen.getByRole('switch', { name: /^Sam/ }))
    const answer = engine.answer
    engine.answer = (m, i) => (m === 'groups.roles.save' ? Promise.reject({ code: 'not_confirmed' }) : answer(m, i))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('You didn’t confirm it, so nothing was changed.')).toBeVisible()
    expect(screen.getByRole('switch', { name: /^Sam/ })).toBeEnabled()
    engine.answer = answer
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '@Finance' })).toBeNull())
    expect(club.group.revision).toBe('43')
  })

  it('keeps what is being changed while the phone asks for the person, and checks the sign-in only after they really left', async () => {
    await info()
    fireEvent.click(await screen.findByRole('button', { name: /@Finance/ }))
    fireEvent.click(screen.getByRole('switch', { name: /^Sam/ }))
    const answer = engine.answer
    let confirm!: () => void
    engine.answer = (m, i) => (m === 'groups.roles.save' ? new Promise((resolve, reject) => { confirm = () => { try { resolve(answer(m, i)) } catch (e) { reject(e) } } }) : answer(m, i))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const lists = sent('groups.list').length
    // The prompt covers the app, and goes.
    await act(async () => { for (const listener of app.listeners) { listener({ isActive: false }); listener({ isActive: true }) } })
    expect(screen.getByRole('dialog', { name: '@Finance' })).toBeVisible()
    expect(sent('groups.list')).toHaveLength(lists)
    // On some phones it is a screen of its own, which hides the page.
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(sent('groups.list')).toHaveLength(lists)
    await act(async () => confirm())
    await waitFor(() => expect(club.state.roles[0]!.memberIds).toEqual(['jo', 'sam']))
    await waitFor(() => expect(sent('groups.list').length).toBeGreaterThan(lists), { timeout: 3000 })
  })

  it('shows no sheet to save when the Group has an ability this app does not know', async () => {
    club.state.extra = [{ abilityId: 'deploy', kind: 'act', version: 1, to: [{ kind: 'everyone' }] }]
    await info()
    await scout()
    expect(await screen.findByText('Could not load what this bot can do.')).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Who can use it' })).toBeNull()
  })

  it('offers none of it where the Group’s server lacks it, or the client does', async () => {
    club.state.offered = []
    await info()
    await waitFor(() => expect(sent('groups.features').length).toBeGreaterThan(0))
    expect(screen.queryByRole('region', { name: 'Roles' })).toBeNull()
    cleanup()
    engine.methods = undefined
    engine.asked = []
    await info()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(screen.queryByRole('region', { name: 'Roles' })).toBeNull()
    expect(engine.asked.filter(call => /features|roles|rights/.test(call.method))).toEqual([])
  })
})

describe('what may go to the client', () => {
  const session = async () => (await nativeGroups(true)!.session()) as Session
  /** The answers to `groups.features` come only once let go, each as it was when asked. */
  function holdFeatures() {
    const answer = engine.answer, waiting: (() => void)[] = []
    engine.answer = (m, i) => {
      if (m !== 'groups.features') return answer(m, i)
      const said = answer(m, i)
      return new Promise(resolve => { waiting.push(() => resolve(said)) })
    }
    return (n: number) => waiting[n]!()
  }
  const roles = (request: Session['request']) => request('groups.roles.list', { groupId: 'club' })

  it('reads the roles on the first answer of what the Group offers, while another screen still asks it', async () => {
    const { request } = await session()
    const release = holdFeatures()
    const first = request('groups.features', { groupId: 'club' }), second = request('groups.features', { groupId: 'club' })
    release(0)
    expect((await first).methods).toContain('groups.roles.list')
    await expect(roles(request)).resolves.toMatchObject({ version: 42 })
    release(1)
    expect((await second).methods).toContain('groups.roles.list')
    await expect(roles(request)).resolves.toMatchObject({ version: 42 })
    expect(sent('groups.roles.list')).toHaveLength(2)
  })

  it('offers no more than the newer answer once an older one comes after it', async () => {
    const { request } = await session()
    const release = holdFeatures()
    const older = request('groups.features', { groupId: 'club' })
    club.state.offered = club.state.offered.filter(method => !method.startsWith('groups.roles.'))
    const newer = request('groups.features', { groupId: 'club' })
    release(1)
    expect((await newer).methods).not.toContain('groups.roles.list')
    release(0)
    expect((await older).methods).not.toContain('groups.roles.list')
    await expect(roles(request)).rejects.toMatchObject({ code: 'not_available' })
    expect(sent('groups.roles.list')).toEqual([])
  })

  it('offers nothing on an older answer that comes after the newest ask failed', async () => {
    const { request } = await session()
    const answer = engine.answer
    let go = () => {}, n = 0
    engine.answer = (m, i) => {
      if (m !== 'groups.features') return answer(m, i)
      if (++n > 1) throw { code: 'forbidden' }
      const said = answer(m, i)
      return new Promise(resolve => { go = () => resolve(said) })
    }
    const older = request('groups.features', { groupId: 'club' })
    await expect(request('groups.features', { groupId: 'club' })).rejects.toMatchObject({ code: 'forbidden' })
    go()
    await expect(older).rejects.toMatchObject({ code: 'stale_revision' })
    await expect(roles(request)).rejects.toMatchObject({ code: 'not_available' })
    expect(sent('groups.roles.list')).toEqual([])
  })

  it('offers nothing once the newest ask failed, until the Group is asked again', async () => {
    const { request } = await session()
    await request('groups.features', { groupId: 'club' })
    const answer = engine.answer
    engine.answer = (m, i) => (m === 'groups.features' ? (() => { throw { code: 'timeout' } })() : answer(m, i))
    await expect(request('groups.features', { groupId: 'club' })).rejects.toMatchObject({ code: 'timeout' })
    await expect(roles(request)).rejects.toMatchObject({ code: 'not_available' })
    engine.answer = answer
    await request('groups.features', { groupId: 'club' })
    await expect(roles(request)).resolves.toMatchObject({ version: 42 })
  })
  it('is only what this Group offers now, and approvals never carry a Group', async () => {
    const { request } = await session()
    const list = () => request('groups.roles.list', { groupId: 'club' })
    await expect(list()).rejects.toMatchObject({ code: 'not_available' })
    await request('groups.features', { groupId: 'club' })
    await expect(list()).resolves.toMatchObject({ version: 42 })
    await expect(request('groups.roles.list', { groupId: 'other' })).rejects.toMatchObject({ code: 'not_available' })
    await expect(request('groups.approvals.list', {})).rejects.toMatchObject({ code: 'not_available' })
    // Offered, but not in this build.
    club.state.offered = ['groups.private.list', 'groups.made.up']
    expect((await request('groups.features', { groupId: 'club' })).methods).toEqual(['groups.audience'])
    await expect(list()).rejects.toMatchObject({ code: 'not_available' })
    // Not known any more: nothing goes on an old answer.
    club.state.offered = STAGE3
    await request('groups.features', { groupId: 'club' })
    const answer = engine.answer
    engine.answer = (m, i) => (m === 'groups.features' ? Promise.reject({ code: 'timeout' }) : answer(m, i))
    await expect(request('groups.features', { groupId: 'club' })).rejects.toMatchObject({ code: 'timeout' })
    await expect(list()).rejects.toMatchObject({ code: 'not_available' })
    engine.methods = [...STAGE3, 'groups.approvals.list']
    club.state.offered = ['groups.approvals.list']
    engine.answer = (m, i) => (m === 'groups.approvals.list' ? { cards: [], agreements: [] } : answer(m, i))
    const other = await session()
    await other.request('groups.features', { groupId: 'club' })
    await expect(other.request('groups.approvals.list', {})).resolves.toEqual({ cards: [], agreements: [] })
    expect(sent('groups.approvals.list')).toEqual([{}])
  })

  it('takes no answer of another place, with something missing, or twice the same', async () => {
    const { request } = await session()
    await request('groups.features', { groupId: 'club' })
    const good = engine.answer
    const read = () => request('groups.roles.list', { groupId: 'club' })
    for (const change of [{ groupId: 'other' }, { version: -1 }, { version: '1e3' }, { version: '9007199254740993' }, { canEdit: 'yes' }, { roles: [{ roleId: 'a', name: '', memberIds: [] }] },
      { roles: [{ roleId: 'a', name: 'A', memberIds: [] }, { roleId: 'a', name: 'B', memberIds: [] }] }, { roles: null }]) {
      engine.answer = (m, i) => (m === 'groups.roles.list' ? { ...good(m, i), ...change } : good(m, i))
      await expect(read()).rejects.toMatchObject({ code: 'cannot_check' })
    }
    engine.answer = (m, i) => (m === 'groups.roles.list' ? { ...good(m, i), version: '42' } : good(m, i))
    await expect(read()).resolves.toMatchObject({ version: 42 })
    engine.answer = (m, i) => (m === 'groups.rights.read' ? { ...good(m, i), botId: 'other' } : good(m, i))
    await expect(request('groups.rights.read', { groupId: 'club', botId: 'scout' })).rejects.toMatchObject({ code: 'cannot_check' })
  })
})

/** The first answer to `method` is read at once but comes only once let go; later ones come at once. */
function holdFirst(method: string) {
  const answer = engine.answer
  let go = () => {}
  const held = new Promise<void>(resolve => { go = resolve })
  let first = true
  engine.answer = (m, i) => {
    if (m !== method || !first) return answer(m, i)
    first = false
    const said = answer(m, i)
    return held.then(() => said)
  }
  return () => act(async () => { go() })
}
const finance = () => screen.queryByRole('button', { name: /@Finance/ })

describe('roles while the Group’s live watch comes up', () => {
  it('loads the roles read as the watch began, without a retry, and reads each once', async () => {
    const release = holdFirst('groups.roles.list')
    await info()
    await waitFor(() => expect(sent('watch')).toHaveLength(1))
    await waitFor(() => expect(sent('groups.roles.list')).toHaveLength(1))
    const features = sent('groups.features').length
    // A build without private conversations: nothing it was offered hangs on the watch.
    await tell({ reason: 'coverage', notLive: [] })
    await release()
    expect(await screen.findByRole('button', { name: /@Finance/ })).toBeVisible()
    expect(screen.queryByText('Could not load the roles.')).toBeNull()
    expect(sent('groups.roles.list')).toHaveLength(1)
    expect(sent('groups.features')).toHaveLength(features)
  })

  it('reads them once more, and in full, with the next list once the watch is up', async () => {
    await info()
    await waitFor(() => expect(finance()).not.toBeNull())
    await tell({ reason: 'coverage', notLive: [] })
    const roles = sent('groups.roles.list').length
    club.next()
    await tell({ reason: 'revision', revision: club.group.revision })
    await waitFor(() => expect(sent('groups.roles.list')).toHaveLength(roles + 1))
    await waitFor(() => expect(screen.queryByText('Could not load the roles.')).toBeNull())
    expect(finance()).toBeVisible()
    expect(sent('groups.roles.list')).toHaveLength(roles + 1)
  })

  it('still shows that the Group refused them', async () => {
    await info()
    await waitFor(() => expect(finance()).not.toBeNull())
    await tell({ reason: 'coverage', notLive: [] })
    const answer = engine.answer
    engine.answer = (m, i) => (m === 'groups.roles.list' ? (() => { throw { code: 'access_denied' } })() : answer(m, i))
    club.next()
    await tell({ reason: 'revision', revision: club.group.revision })
    expect(await screen.findByText('Could not load the roles.')).toBeVisible()
    expect(finance()).toBeNull()
  })

  it('shows nothing of them once they are no longer offered', async () => {
    await info()
    await waitFor(() => expect(finance()).not.toBeNull())
    await tell({ reason: 'coverage', notLive: [] })
    const roles = sent('groups.roles.list').length, features = sent('groups.features').length
    club.state.offered = club.state.offered.filter(method => !method.startsWith('groups.roles.'))
    await tell({ reason: 'permissions', what: 'rights' })
    await waitFor(() => expect(sent('groups.features').length).toBeGreaterThan(features))
    expect(finance()).toBeNull()
    expect(screen.queryByText('Could not load the roles.')).toBeNull()
    expect(sent('groups.roles.list')).toHaveLength(roles)
  })

  it('shows nothing of an answer read before access may have changed', async () => {
    const release = holdFirst('groups.roles.list')
    await info()
    await waitFor(() => expect(sent('groups.roles.list')).toHaveLength(1))
    club.state.roles = [{ roleId: 'fin', name: 'Money', memberIds: ['jo'] }]
    await tell({ reason: 'permissions', what: 'rights' })
    expect(await screen.findByRole('button', { name: /@Money/ })).toBeVisible()
    await release()
    expect(finance()).toBeNull()
    expect(screen.getByRole('button', { name: /@Money/ })).toBeVisible()
  })
})
