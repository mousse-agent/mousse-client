import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Changed, GroupInfo, GroupsSource, Request } from '../../src/ui/groups/contract'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { nativeGroups } from '../../src/ui/groups/native'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlas } from './atlas'
import { wholePage } from './whole'

// The phone's own Groups, so the saved list stays on screen while the sign-in is checked again, as on a phone.
vi.mock('../../src/ui/groups/native', () => ({ nativeGroups: vi.fn() }))

// Another Android screen over the app (a permission prompt, Settings) pauses it, and Back resumes it.
const app = vi.hoisted(() => ({ listeners: [] as Array<(state: { isActive: boolean }) => void> }))
vi.mock('@capacitor/app', async original => {
  const real = await original<typeof import('@capacitor/app')>()
  return {
    ...real,
    App: {
      ...real.App,
      addListener: async (name: string, listener: (state: { isActive: boolean }) => void) => {
        if (name === 'appStateChange') app.listeners.push(listener)
        return { remove: async () => undefined }
      },
    },
  }
})

let visibility: DocumentVisibilityState = 'visible'
// A person of their own for each test: what one saved is not another's.
let person = 0
beforeEach(() => {
  person += 1
  app.listeners = []
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); forgetUnconfirmedSends() })

type SignIn = { profileId: string; sessionId: string }
const held = <T,>() => {
  let answer!: (value: T) => void
  const promise = new Promise<T>(resolve => { answer = resolve })
  return { promise, answer: (value: T) => act(async () => answer(value)) }
}

/** Atlas with #general and #plans, signed in as this test's person in session `s`. */
async function mount({ manage = false, direct = false } = {}) {
  const group = (): GroupInfo => {
    const info = atlas()
    if (direct) info.revision = '1'
    info.channels = [{ ...info.channels[0], unread: 0 }, { channelId: 'p', name: 'plans', isGeneral: false, unread: 0 }]
    return info
  }
  const state = {
    groups: [group()], messages: ['one'], signIn: { profileId: `p${person}`, sessionId: 's' } as SignIn, refused: new Set<string>(),
    adminsOnly: false,
    /** Whether messages reach the channel; else it is never known. */
    takes: false,
    /** While set, the channel's details answer only when it is answered. */
    details: undefined as Promise<unknown> | undefined,
    /** While set, the list answers only when it is answered. */
    list: undefined as Promise<unknown> | undefined,
    /** Who is in each channel, when not everyone. */
    members: {} as Record<string, string[]>,
    /** What was asked to change, by method. */
    writes: [] as { method: string; input: Record<string, unknown> }[],
  }
  let changed!: (event: Changed) => void
  const asked: string[] = []
  const sessions: Promise<SignIn>[] = []
  const watch = vi.fn(async (_groupId: string, _channelIds: string[]) => {})
  const unwatch = vi.fn(async (_groupId: string) => {})
  const request = ((method: string, input: { groupId: string; channelId: string }) => {
    asked.push(method.replace('groups.', ''))
    const found = state.groups.find(g => g.groupId === input.groupId)
    if (method === 'groups.list') return (state.list ?? Promise.resolve()).then(() => ({ groups: structuredClone(state.groups) }))
    if (method === 'groups.features') return Promise.resolve({ methods: direct ? ['groups.audience'] : [] })
    if (method === 'groups.send') {
      const { text, clientMessageId } = input as unknown as { text: string; clientMessageId: string }
      if (!state.takes) return Promise.reject({ code: 'timeout' })
      return Promise.resolve({ groupId: 'atlas', channelId: input.channelId, clientMessageId, messageId: text, sequence: String(state.messages.push(text)) })
    }
    if (!found || state.refused.has(input.channelId)) return Promise.reject({ code: 'access_denied' })
    if (found.unreachable) return Promise.reject({ code: found.unreachable })
    if (method === 'groups.audience') return Promise.resolve({
      version: Number(found.revision), everyone: false, laterReadEarlier: true, bots: [],
      readers: found.members.map(({ memberId, name }) => ({ memberId, name, why: 'member' })),
    })
    if (method === 'groups.info') return Promise.resolve(structuredClone(found))
    if (method === 'groups.pending.list') return Promise.resolve({ groupId: 'atlas', requests: [{ requestId: 'r1', displayName: 'Kai', comparison: '12 34' }] })
    if (method === 'groups.channels.update' || method === 'groups.pending.decide') {
      state.writes.push({ method, input: structuredClone(input) as Record<string, unknown> })
      return Promise.resolve({ groupId: 'atlas', channelId: input.channelId, requestId: 'r1', revision: String(BigInt(found.revision) + 1n) })
    }
    if (method === 'groups.open') {
      return Promise.resolve(wholePage({ groupId: 'atlas', channelId: input.channelId, head: String(state.messages.length),
        messages: state.messages.map((text, i) => ({ messageId: text, memberId: 'jo', text, sequence: `${i + 1}` })) }))
    }
    const channel = found.channels.find(c => c.channelId === input.channelId)!
    const details = () => ({ ...channel, groupId: found.groupId, revision: found.revision, memberIds: channel.isGeneral ? found.members.map(m => m.memberId) : state.members[channel.channelId] ?? found.members.map(m => m.memberId), botIds: [], canManage: true, adminsOnly: state.adminsOnly, muted: false })
    return state.details ? state.details.then(details) : Promise.resolve(details())
  }) as unknown as Request
  const source: GroupsSource = {
    session: async () => ({ ...await (sessions.shift() ?? state.signIn), writable: true, chat: true, manage, request, ...(direct ? {} : { watch, unwatch: async (groupId: string, by?: string) => { if (by !== 'list') await unwatch(groupId) } }) }),
    listen: async notify => { changed = notify; return () => {} },
  }
  vi.mocked(nativeGroups).mockReturnValue(source)
  function Chats() {
    const directory = useGroups(true)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  render(<Chats />)
  await screen.findByRole('region', { name: 'Atlas' }, { timeout: 4000 })
  return {
    state, watch, unwatch,
    since: () => asked.splice(0),
    tell: (event: object) => act(async () => changed({ groupId: 'atlas', ...event } as Changed)),
    /** The next sign-in check answers only when told to. */
    holdSession() {
      const answer = held<SignIn>()
      sessions.push(answer.promise)
      return answer
    },
    async open(name = 'general') {
      fireEvent.click(screen.getByLabelText(`Open #${name}`))
      await screen.findByText('one', {}, { timeout: 4000 })
      asked.length = 0
      return screen.getByRole('textbox', { name: 'Message' })
    },
    /** Another screen covers the app, as the page and Capacitor tell it. */
    async away() {
      visibility = 'hidden'
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
        for (const listener of app.listeners) listener({ isActive: false })
      })
    },
    /** Back in the app, told by the page and then, separately, by Capacitor. */
    async backTwice() {
      visibility = 'visible'
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
      await act(async () => { for (const listener of app.listeners) listener({ isActive: true }) })
    },
    /** Back in the app. */
    async back() {
      visibility = 'visible'
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
        for (const listener of app.listeners) listener({ isActive: true })
      })
    },
  }
}

it('drops a direct channel’s readers during a foreground check and names only the new readers after it', async () => {
  const { state, open, away, back } = await mount({ direct: true })
  const group = state.groups[0]!
  await open('plans')
  // Who can read it is in the channel's info.
  fireEvent.click(screen.getAllByRole('button', { name: 'Channel info for #plans' })[0]!)
  const line = () => screen.queryByRole('button', { name: /^(Could read at .+|Can read):/ })
  await waitFor(() => expect(line()).toHaveTextContent('you and Jo'))
  await away()
  const next = held<void>()
  state.list = next.promise
  group.revision = '2'
  group.members = group.members.slice(0, 1)
  group.bots = group.bots.filter(bot => bot.ownerMemberId !== 'jo')
  await back()
  expect(line()).toBeNull()
  await next.answer()
  await waitFor(() => expect(line()).toHaveTextContent('you'))
  expect(line()).not.toHaveTextContent('Jo')
})

it('keeps the open channel and its draft when the person comes back in the same sign-in, and reads it again', async () => {
  const { state, since, unwatch, open, away, back } = await mount()
  const box = await open()
  fireEvent.change(box, { target: { value: 'half a thought' } })
  await away()
  // Nothing is read while the person is elsewhere, or it would count as read unseen.
  expect(since()).toEqual([])
  state.messages = ['one', 'two']
  await back()
  expect(await screen.findByText('two')).toBeVisible()
  expect(since()).toContain('open')
  // The same chat, not one opened anew, with what was typed.
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('half a thought')
  // Its live watch goes on.
  expect(unwatch).not.toHaveBeenCalled()
})

it('keeps the chat through a pause and resume with the page still visible, as for a permission prompt', async () => {
  const { state, open } = await mount()
  const box = await open()
  fireEvent.change(box, { target: { value: 'say it' } })
  state.messages = ['one', 'two']
  await act(async () => { for (const listener of app.listeners) listener({ isActive: false }) })
  await act(async () => { for (const listener of app.listeners) listener({ isActive: true }) })
  expect(await screen.findByText('two')).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('say it')
})

it('keeps the open channel through every return to the app while its Group gives no answer', async () => {
  const { state, open, away, back } = await mount()
  const box = await open()
  fireEvent.change(box, { target: { value: 'half a thought' } })
  Object.assign(state.groups[0]!, { unreachable: 'unavailable' })
  // The first list without an answer is saved too: the return after it starts from that one.
  for (let returns = 0; returns < 3; returns++) {
    await away()
    const list = held<void>()
    state.list = list.promise
    await back()
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
    await list.answer()
    // One quiet line, over what was read before.
    expect(await screen.findByText(/^No connection to Atlas/)).toBeVisible()
    expect(screen.queryByText(/Atlas can’t be opened|Could not load/)).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  }
  expect(box).toHaveValue('half a thought')
  // Back in the list its channels are still there to open.
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(screen.getByText('No answer')).toBeVisible()
  fireEvent.click(screen.getByLabelText('Open #general'))
  expect(await screen.findByText('one')).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('half a thought')
})

it('says why a Group can not be opened when it is more than no answer, and lists none of its channels', async () => {
  const { state, open, away, back } = await mount()
  await open()
  await away()
  Object.assign(state.groups[0]!, { unreachable: 'trust_failed' })
  await back()
  expect(await screen.findByText(/^Atlas can’t be opened right now. Its server could not prove/)).toBeVisible()
  expect(screen.queryByText(/^No connection to Atlas/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(screen.getByText('Not trusted')).toBeVisible()
  expect(screen.queryByLabelText('Open #general')).toBeNull()
})

it('takes no message as the member the person was before they left and came back', async () => {
  const { state, open, away, back } = await mount()
  const box = await open()
  await away()
  const [group] = state.groups
  group.bots = group.bots.filter(bot => bot.ownerMemberId !== group.myMemberId)
  group.myMemberId = group.members[0].memberId = 'mina-again'
  changedElsewhere(state.groups[0])
  const details = held<void>()
  state.details = details.promise
  await back()
  await settle()
  fireEvent.change(box, { target: { value: 'I am back' } })
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  await details.answer()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
})

it('takes a message at once on return, and sends it once the channel says it may go', async () => {
  const { state, open, away, back, since } = await mount()
  state.takes = true
  const box = await open()
  await away()
  const list = held<void>()
  state.list = list.promise
  const details = held<void>()
  state.details = details.promise
  await back()
  since()
  fireEvent.change(box, { target: { value: 'I am back' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText('I am back')).toBeVisible()
  expect(box).toHaveValue('')
  expect(screen.getByRole('img', { name: 'Sending' })).toBeVisible()
  await list.answer()
  await settle()
  expect(since()).not.toContain('send')
  await details.answer()
  await waitFor(() => expect(screen.queryByRole('img', { name: 'Sending' })).toBeNull())
  expect(state.messages).toEqual(['one', 'I am back'])
})

it('sends nothing written on return when somebody else signed in meanwhile', async () => {
  const { state, open, away, back, since, holdSession } = await mount()
  state.takes = true
  const box = await open()
  await away()
  // The page and Capacitor each have it checked.
  const checks = [holdSession(), holdSession()]
  await back()
  fireEvent.change(box, { target: { value: 'not theirs' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText('not theirs')).toBeVisible()
  for (const check of checks) await check.answer({ profileId: 'other', sessionId: 'other' })
  await settle()
  fireEvent.click(await screen.findByLabelText('Open #general'))
  expect(await screen.findByText('one')).toBeVisible()
  expect(screen.queryByText('not theirs')).toBeNull()
  expect(since()).not.toContain('send')
})

it('goes on with what was sent before the person left the app once they are back, in the order it was written', async () => {
  const { state, open, away, back } = await mount()
  const box = await open()
  const unsent = () => [...document.querySelectorAll('.is-own .mg-msg__text')].map(words => words.textContent)
  for (const text of ['did it go?', 'and this?']) {
    fireEvent.change(box, { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  }
  await act(async () => {})
  expect(unsent()).toEqual(['did it go?', 'and this?'])
  await away()
  await back()
  expect(unsent()).toEqual(['did it go?', 'and this?'])
  expect(screen.getAllByRole('img', { name: 'Sending' })).toHaveLength(2)
  await away()
  state.takes = true
  await back()
  await waitFor(() => expect(screen.queryByRole('img', { name: 'Sending' })).toBeNull())
  expect(state.messages).toEqual(['one', 'did it go?', 'and this?'])
})

it('closes the channel and forgets the draft when the person came back in a new sign-in', async () => {
  const { state, open, away, back } = await mount()
  fireEvent.change(await open(), { target: { value: 'not for the next one' } })
  await away()
  state.signIn = { ...state.signIn, sessionId: 's2' }
  await back()
  await screen.findByLabelText('Open #general')
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  fireEvent.click(screen.getByLabelText('Open #general'))
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('closes the channel and forgets the draft when another person signed in meanwhile', async () => {
  const { state, open, away, back } = await mount()
  fireEvent.change(await open(), { target: { value: 'mine only' } })
  await away()
  state.signIn = { profileId: `q${person}`, sessionId: 's' }
  await back()
  await screen.findByLabelText('Open #general')
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  fireEvent.click(screen.getByLabelText('Open #general'))
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('takes the history away and keeps what was typed when the channel is refused on return', async () => {
  const { state, open, away, back } = await mount()
  fireEvent.change(await open('plans'), { target: { value: 'my plan' } })
  await away()
  state.groups[0].channels = state.groups[0].channels.filter(c => c.channelId !== 'p')
  state.refused.add('p')
  await back()
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('my plan')
  expect(screen.queryByText('one')).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
})

it('leaves a channel the person closed closed after a return', async () => {
  const { open, away, back } = await mount()
  await open()
  fireEvent.click(screen.getByLabelText('Back'))
  await away()
  await back()
  await screen.findByLabelText('Open #general')
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  expect(screen.queryByText('one')).toBeNull()
})

it('ignores a sign-in check that answers after a newer one', async () => {
  const { state, open, away, back, holdSession } = await mount()
  const box = await open()
  fireEvent.change(box, { target: { value: 'still mine' } })
  await away()
  // The page's check is overtaken by Capacitor's, which answers first with the same sign-in.
  const late = holdSession()
  state.messages = ['one', 'two']
  await back()
  expect(await screen.findByText('two')).toBeVisible()
  await late.answer({ profileId: `q${person}`, sessionId: 'other' })
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('still mine')
  expect(screen.getByText('two')).toBeVisible()
})

it.each(['the newer', 'the older'])('keeps the chat when two checks of the sign-in overlap and %s answers first', async first => {
  const { state, open, away, backTwice, holdSession } = await mount()
  const box = await open()
  fireEvent.change(box, { target: { value: 'still here' } })
  await away()
  const checks = [holdSession(), holdSession()]
  await backTwice()
  // Both checks are under way: the saved list holds the chat open meanwhile.
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  state.messages = ['one', 'two']
  for (const check of first === 'the newer' ? [...checks].reverse() : checks) await check.answer(state.signIn)
  expect(await screen.findByText('two')).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('still here')
})

it('sends nothing on return until the channel says again who may', async () => {
  const { state, tell, open, away, back, since } = await mount()
  state.groups[0].role = 'member'
  state.groups[0].members[0].role = 'member'
  await tell({ reason: 'revision', revision: state.groups[0].revision })
  fireEvent.change(await open(), { target: { value: 'can I?' } })
  expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  await away()
  // Made admins-only while the person was away; its details answer late.
  state.adminsOnly = true
  let answer!: () => void
  state.details = new Promise<void>(resolve => { answer = resolve })
  await back()
  await waitFor(() => expect(screen.getByRole('region', { name: 'Atlas' })).toBeInTheDocument())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await settle()
  await act(async () => answer())
  expect(await screen.findByText('Only admins can post in this channel.')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  // What was written stays, to remove: it did not go.
  expect(screen.getByRole('alert')).toHaveTextContent('Not sent')
  expect(since()).not.toContain('send')
})

it('still says that the server needs an update after a return in the same sign-in, until the watch begins', async () => {
  const { tell, away, back } = await mount()
  await tell({ reason: 'ended', error: 'server_update_required' })
  const row = () => within(screen.getByRole('region', { name: 'Atlas' }))
  expect(row().getByText('Needs an update')).toBeVisible()
  await away()
  await back()
  expect(row().getByText('Needs an update')).toBeVisible()
  await tell({ reason: 'resumed' })
  expect(row().queryByText('Needs an update')).toBeNull()
})

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
/** The Group as another admin left it while the person was away: a newer revision. */
const changedElsewhere = (group: GroupInfo) => { group.revision = String(BigInt(group.revision) + 1n) }

it('sends nothing on details read while the list was still loading, when that list says otherwise', async () => {
  const { state, tell, open, away, back, since } = await mount()
  state.groups[0].role = 'member'
  state.groups[0].members[0].role = 'member'
  await tell({ reason: 'revision', revision: state.groups[0].revision })
  fireEvent.change(await open(), { target: { value: 'can I?' } })
  await away()
  const list = held<void>()
  state.list = list.promise
  await back()
  // The channel answered against the saved list, before the new one came.
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await settle()
  // Meanwhile the channel became admins-only, at a newer revision; its details for that answer late.
  changedElsewhere(state.groups[0])
  state.adminsOnly = true
  const details = held<void>()
  state.details = details.promise
  state.list = undefined
  await list.answer()
  await settle()
  await details.answer()
  expect(await screen.findByText('Only admins can post in this channel.')).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('Not sent')
  expect(since()).not.toContain('send')
})

it('never puts back a member taken out of a channel while its access form was open', async () => {
  const { state, away, back } = await mount()
  state.members.p = ['jo', 'mina']
  fireEvent.click(screen.getByLabelText('Channel info for #plans'))
  fireEvent.click(await screen.findByRole('button', { name: 'Manage access' }))
  await screen.findByLabelText('Channel name')
  await away()
  // Another admin took Jo out.
  state.members.p = ['mina']
  changedElsewhere(state.groups[0])
  await back()
  await settle()
  if (!screen.queryByLabelText('Channel name')) fireEvent.click(await screen.findByRole('button', { name: 'Manage access' }))
  fireEvent.change(await screen.findByLabelText('Channel name'), { target: { value: 'roadmap' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(state.writes).toHaveLength(1))
  expect(state.writes[0].input).toMatchObject({ name: 'roadmap', memberIds: ['mina'], expectedRevision: state.groups[0].revision })
})

it('decides a join request at the Group\'s revision as read after a return', async () => {
  const { state, away, back } = await mount({ manage: true })
  fireEvent.click(screen.getByLabelText('Group info for Atlas'))
  await screen.findByLabelText('Approve Kai')
  await away()
  changedElsewhere(state.groups[0])
  await back()
  await settle()
  fireEvent.click(await screen.findByLabelText('Approve Kai'))
  await waitFor(() => expect(state.writes).toHaveLength(1))
  expect(state.writes[0]).toMatchObject({ method: 'groups.pending.decide', input: { expectedRevision: state.groups[0].revision, requestId: 'r1', approve: true } })
})
